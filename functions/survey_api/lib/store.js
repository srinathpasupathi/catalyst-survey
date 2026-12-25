'use strict';
// The only file that talks to Catalyst.
const { setTimeout: sleep } = require('node:timers/promises');
const { zcAuth } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');

const REVISIONS = 'SurveyRevisions';
const INVITATIONS = 'SurveyInvitations';
const ANSWERS = 'SurveyAnswers';
const PAGE = 300; // the most rows ZCQL returns
const MAX_PAGES = 50;
const ATTEMPTS = 4;
// These must have "Is Unique" ticked. The one in SurveyAnswers is what makes an
// invitation work only once.
const UNIQUE_COLUMNS = [[REVISIONS, 'revision_key'], [INVITATIONS, 'token_hash'], [ANSWERS, 'answer_key']];
let uniqueColumnsChecked = false;

async function getStore(req) {
  // Admin scope, because neither the editor nor the people who answer have a
  // Catalyst account. That makes this function the only guard.
  const app = await zcAuth.init(req, { scope: 'admin' });
  // Always pass the app to the service class, so calls run with the scope you chose.
  const datastore = new Datastore(app);

  // Only SELECT and DELETE go through here, so a call that is refused with 429 can be repeated.
  async function query(table, zcql) {
    for (let attempt = 1; ; attempt++) {
      try {
        return ((await datastore.executeZCQLQuery(zcql)) || []).map((row) => row[table]);
      } catch (err) {
        if (err?.statusCode !== 429 || attempt === ATTEMPTS) throw err;
        await sleep(attempt * 100 + Math.random() * 100);
      }
    }
  }

  // Page by page. LIMIT counts from 1: "LIMIT 1,300" gives the first 300 rows.
  // The order is by a unique column that never changes. A row that is added while
  // we read can move another one to the next page, so skip what we have seen.
  async function* pages(table, columns, where, key) {
    const seen = new Set();
    for (let page = 0; page < MAX_PAGES; page++) {
      const rows = await query(table, `SELECT ${columns} FROM ${table}${where} ORDER BY ${key} ASC LIMIT ${page * PAGE + 1},${PAGE}`);
      yield rows.filter((row) => !seen.has(row[key]) && seen.add(row[key]));
      if (rows.length < PAGE) return;
    }
    throw new Error(`${table} has more rows than this app is made for`);
  }
  async function readAll(...args) {
    const all = [];
    for await (const rows of pages(...args)) all.push(...rows);
    return all;
  }
  const one = async (table, where) => (await query(table, `SELECT * FROM ${table} WHERE ${where} LIMIT 1,1`))[0];

  return {
    async assertUniqueColumns() {
      if (uniqueColumnsChecked) return;
      for (const [table, name] of UNIQUE_COLUMNS) {
        const column = (await datastore.table(table).getAllColumns()).find((c) => c.column_name === name);
        if (!column || String(column.is_unique) !== 'true') throw new Error(`${table}.${name} must exist and have "Is Unique" ticked`);
      }
      uniqueColumnsChecked = true;
    },

    latest: async (id) => toSurvey(await one(REVISIONS, `survey_id = ${literal(id)} ORDER BY revision_no DESC`)),
    revision: async (id, no) => toSurvey(await one(REVISIONS, `revision_key = ${literal(`${id}.${int(no)}`)}`)),
    // Every revision with this version number has the same questions.
    version: async (id, version) => toSurvey(await one(REVISIONS, `survey_id = ${literal(id)} AND version_no = ${int(version)}`)),
    async list() {
      const columns = 'revision_key, survey_id, revision_no, version_no, survey_state, invite_only, title_text, created_ms';
      const latest = new Map();
      for (const row of (await readAll(REVISIONS, columns, '', 'revision_key')).map(toSurvey)) {
        if (!(latest.get(row.id)?.revision > row.revision)) latest.set(row.id, row);
      }
      return [...latest.values()];
    },
    // Rows in this table are added and never changed.
    insertRevision: (s) => datastore.table(REVISIONS).insertRow({
      revision_key: `${s.id}.${s.revision}`,
      survey_id: s.id,
      revision_no: s.revision,
      version_no: s.version,
      revision_token: s.token,
      survey_state: s.state,
      invite_only: s.inviteOnly ? 'yes' : 'no',
      title_text: s.title,
      ...(s.intro && { intro_text: s.intro }), // left out when there is nothing to say
      questions_json: JSON.stringify(s.questions),
      created_ms: s.at,
    }),

    insertInvitations: (rows) => datastore.table(INVITATIONS).insertRows(rows.map((r) => ({
      token_hash: r.hash, survey_id: r.surveyId, created_ms: r.at, ...(r.label && { invite_label: r.label }),
    }))),
    invitations: async (surveyId) => (await readAll(INVITATIONS, 'token_hash, survey_id, invite_label, created_ms',
      ` WHERE survey_id = ${literal(surveyId)}`, 'token_hash')).map(toInvitation),
    invitation: async (hash) => toInvitation(await one(INVITATIONS, `token_hash = ${literal(hash)}`)),

    insertAnswer: (a) => datastore.table(ANSWERS).insertRow({
      answer_key: a.key, survey_id: a.surveyId, version_no: a.version, submit_id: a.submitId, answers_json: JSON.stringify(a.answers),
    }),
    answer: async (key) => toAnswer(await one(ANSWERS, `answer_key = ${literal(key)}`)),
    answerKeys: async (surveyId) => (await readAll(ANSWERS, 'answer_key', ` WHERE survey_id = ${literal(surveyId)}`, 'answer_key')).map((r) => r.answer_key),
    countAnswers: async (surveyId) => Number((await query(ANSWERS, `SELECT COUNT(ROWID) FROM ${ANSWERS} WHERE survey_id = ${literal(surveyId)}`))[0]?.['COUNT(ROWID)'] || 0),
    // One page at a time, so that not all answers are in memory at once.
    async* answerPages(surveyId) {
      for await (const rows of pages(ANSWERS, 'answer_key, survey_id, version_no, submit_id, answers_json', ` WHERE survey_id = ${literal(surveyId)}`, 'answer_key')) {
        yield rows.map(toAnswer);
      }
    },

    // A ZCQL DELETE removes at most 300 rows and does not say that more are left,
    // so repeat it until a SELECT finds nothing.
    async deleteRows(kind, surveyId) {
      const table = { answers: ANSWERS, invitations: INVITATIONS, revisions: REVISIONS }[kind];
      const where = `survey_id = ${literal(surveyId)}`;
      for (let round = 0; round < MAX_PAGES * 2; round++) {
        await query(table, `DELETE FROM ${table} WHERE ${where}`);
        if (!await one(table, where)) return;
      }
      throw new Error(`${table} still has rows of a deleted survey`);
    },
  };
}

// ZCQL has no bind parameters. Only IDs, hashes and numbers are ever put into a
// query, so refuse everything else instead of trying to escape it.
function literal(value) {
  if (typeof value !== 'string' || !/^[a-z0-9.-]{1,100}$/.test(value)) throw new Error('Unsafe value for a ZCQL query');
  return `'${value}'`;
}
function int(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Unsafe number for a ZCQL query');
  return String(value);
}

// Data Store returns numbers as text, so convert them here.
const toSurvey = (r) => r && {
  id: r.survey_id, revision: Number(r.revision_no), version: Number(r.version_no), token: r.revision_token,
  state: r.survey_state, inviteOnly: r.invite_only === 'yes', title: r.title_text, intro: r.intro_text || '',
  questions: JSON.parse(r.questions_json || '[]'), at: Number(r.created_ms),
};
const toInvitation = (r) => r && { hash: r.token_hash, surveyId: r.survey_id, label: r.invite_label || '', at: Number(r.created_ms) };
const toAnswer = (r) => r && {
  key: r.answer_key, surveyId: r.survey_id, version: Number(r.version_no), submitId: r.submit_id, answers: JSON.parse(r.answers_json),
};

module.exports = { getStore };
