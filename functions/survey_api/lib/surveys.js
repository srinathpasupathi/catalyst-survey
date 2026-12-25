'use strict';
// The use cases. `store` is what lib/store.js returns.
const crypto = require('node:crypto');
const { AppError, bad } = require('./errors');
const { parseContent, parseAnswers, parseText, isObject } = require('./questions');
const { createTotals, csvHeader, csvAnswer } = require('./totals');

const MAX_ANSWERS = 5000; // for one survey
const MAX_INVITATIONS = 1000; // for one survey
const MAX_INVITATIONS_AT_ONCE = 100;
const MAX_CSV_CHARACTERS = 5_000_000;
const SURVEY_ID = /^[0-9a-f]{16}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TOKEN = /^inv_[A-Za-z0-9_-]{32}$/;

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const contentOf = ({ title, intro, questions }) => ({ title, intro, questions });
const notFound = () => new AppError(404, 'not_found', 'No such survey');

function parseUuid(value, name) {
  // Lower case only: ZCQL "=" ignores case, a unique column does not.
  if (typeof value !== 'string' || !UUID.test(value)) throw bad(`${name} must be a lower-case UUID`);
  return value;
}
function parseNumber(value, name) {
  if (!Number.isInteger(value) || value < 1 || value > 1e6) throw bad(`${name} must be a whole number from 1`);
  return value;
}

function createSurveys({ store, now = Date.now }) {
  async function latest(id) {
    const survey = SURVEY_ID.test(id) ? await store.latest(id) : undefined;
    if (!survey) throw notFound();
    return survey;
  }

  // The one way to change a survey. Every change is a new row with the next number,
  // and the number is in a unique column. So of several changes that were based on
  // the same revision, only one is saved.
  async function addRevision(survey) {
    await store.assertUniqueColumns();
    const wanted = { ...survey, token: crypto.randomUUID(), at: now() };
    try {
      await store.insertRevision(wanted);
      return wanted;
    } catch (err) {
      // The SDK repeats an insert after a connection error, so the "duplicate" can
      // be our own row: the token tells.
      const saved = await store.revision(survey.id, survey.revision);
      if (!saved) throw err;
      if (saved.token === wanted.token) return wanted;
      return saved;
    }
  }

  async function change(id, body, makePatch) {
    const base = parseNumber(body.revision, 'revision');
    const current = await latest(id);
    if (current.state === 'deleting') throw new AppError(409, 'deleting', 'This survey is being deleted');
    const isWanted = (survey, patch) => survey.revision === base + 1 && Object.keys(patch).every((name) => same(survey[name], patch[name]));
    // Sent again after a lost answer, and nothing happened since: it is saved already.
    if (current.revision === base + 1 && isWanted(current, makePatch(await store.revision(id, base)))) return current;
    if (current.revision !== base) throw changedElsewhere();
    const patch = makePatch(current);
    const saved = await addRevision({ ...current, ...patch, revision: base + 1 });
    if (!isWanted(saved, patch)) throw changedElsewhere();
    return saved;
  }
  const changedElsewhere = () => new AppError(409, 'changed_elsewhere', 'This survey was changed in another tab or by someone else. Load it again.');

  const present = ({ id, revision, version, state, inviteOnly, title, intro, questions }) => ({ id, revision, version, state, inviteOnly, title, intro, questions });

  // ---- for the editor ----

  async function create(body) {
    const content = parseContent(body);
    if (typeof body.inviteOnly !== 'boolean') throw bad('inviteOnly must be true or false');
    // The ID comes from the key, so sending the same request again cannot make a second survey.
    const id = sha256(`survey ${parseUuid(body.key, 'key')}`).slice(0, 16);
    const wanted = { id, revision: 1, version: 1, state: 'draft', inviteOnly: body.inviteOnly, ...content };
    const saved = await addRevision(wanted);
    if (!same(contentOf(saved), content) || saved.inviteOnly !== body.inviteOnly) throw new AppError(409, 'key_reused', 'This key was already used for a different survey');
    return present(saved);
  }

  const save = async (id, body) => {
    const content = parseContent(body);
    return present(await change(id, body, (current) => (same(contentOf(current), content)
      ? { ...content, version: current.version } : { ...content, version: current.version + 1 })));
  };

  async function setState(id, body) {
    if (!['open', 'closed'].includes(body.state)) throw bad('state must be "open" or "closed"');
    return present(await change(id, body, (current) => {
      if (body.state === 'closed' && current.state === 'draft') throw new AppError(409, 'wrong_state', 'This survey is not open');
      return { state: body.state };
    }));
  }

  // Answers go first and the survey last, so a delete that broke off can be repeated.
  async function remove(id, body) {
    const survey = await latest(id);
    if (survey.state === 'open') throw new AppError(409, 'wrong_state', 'Close the survey before you delete it');
    if (body.title !== survey.title) throw bad('Send the exact title to confirm');
    if (survey.state !== 'deleting') await change(id, body, () => ({ state: 'deleting' }));
    for (const kind of ['answers', 'invitations', 'revisions', 'answers']) await store.deleteRows(kind, id);
    return { deleted: true };
  }

  async function invite(id, body) {
    const survey = await latest(id);
    if (!survey.inviteOnly) throw new AppError(409, 'not_invite_only', 'This survey is open to everyone with the link');
    if (survey.state === 'deleting') throw notFound();
    const list = body.labels;
    if (!Array.isArray(list) || !list.length || list.length > MAX_INVITATIONS_AT_ONCE) throw bad(`labels must be a list of 1 to ${MAX_INVITATIONS_AT_ONCE} texts`);
    const labels = list.map((label, i) => parseText(label, `Label ${i + 1}`, 1, 100));
    await store.assertUniqueColumns();
    if ((await store.invitations(id)).length + labels.length > MAX_INVITATIONS) throw new AppError(409, 'too_many', `At most ${MAX_INVITATIONS} invitations for one survey`);
    // 24 random bytes cannot be guessed, so a plain hash is enough. Only the hash is stored.
    const made = labels.map((label) => {
      const token = `inv_${crypto.randomBytes(24).toString('base64url')}`;
      return { label, token, hash: sha256(token), surveyId: id, at: now() };
    });
    try {
      await store.insertInvitations(made);
    } catch (err) {
      const saved = new Set((await store.invitations(id)).map((i) => i.hash));
      if (!made.every((i) => saved.has(i.hash))) throw err;
    }
    return { invitations: made.map(({ label, token }) => ({ label, token })) };
  }

  async function invitations(id) {
    const survey = await latest(id);
    const [list, keys] = await Promise.all([store.invitations(id), store.answerKeys(id)]);
    const used = new Set(keys);
    return {
      invitations: list.sort((a, b) => a.at - b.at || (a.label < b.label ? -1 : 1))
        .map(({ label, hash, at }) => ({ label, createdAt: new Date(at).toISOString(), used: used.has(answerKey(survey, hash)) })),
    };
  }

  async function chosenVersion(id, query) {
    const survey = await latest(id);
    if (query.version === undefined) return survey;
    const version = parseNumber(Number(query.version), 'version');
    const found = version === survey.version ? survey : await store.version(id, version);
    if (!found) throw new AppError(404, 'not_found', 'No such version');
    return found;
  }

  async function results(id, query) {
    const survey = await chosenVersion(id, query);
    const totals = createTotals(survey.questions);
    const versions = new Map();
    for await (const page of store.answerPages(id)) {
      for (const { version, answers } of page) {
        versions.set(version, (versions.get(version) || 0) + 1);
        if (version === survey.version) totals.add(answers);
      }
    }
    return {
      id, version: survey.version, title: survey.title, inviteOnly: survey.inviteOnly, ...totals.get(),
      versions: [...versions].sort((a, b) => a[0] - b[0]).map(([version, count]) => ({ version, answers: count })),
    };
  }

  // Built completely before it is sent. A file that broke off halfway would look finished.
  async function csv(id, query) {
    const survey = await chosenVersion(id, query);
    const parts = [csvHeader(survey.questions)];
    let size = 0;
    for await (const page of store.answerPages(id)) {
      for (const { version, answers } of page) {
        if (version !== survey.version) continue;
        parts.push(csvAnswer(survey.questions, parts.length, answers));
        size += parts.at(-1).length;
        if (size > MAX_CSV_CHARACTERS) throw new AppError(409, 'too_large', 'There is too much text for one export. Export the SurveyAnswers table in the Catalyst console.');
      }
    }
    // The first character tells Excel that the file is UTF-8.
    return { name: `survey-${id}-version-${survey.version}.csv`, text: `\uFEFF${parts.join('')}` };
  }

  const list = async () => ({
    surveys: (await store.list()).sort((a, b) => b.at - a.at)
      .map(({ id, title, state, version, inviteOnly, at }) => ({ id, title, state, version, inviteOnly, changedAt: new Date(at).toISOString() })),
  });

  // ---- for the people who answer ----

  // With an invitation, the key is made from the invitation, so there can be one
  // answer for it. Without one, it is made from the ID of this submit: sending it
  // again gives no second answer, but opening the page again does.
  const answerKey = (survey, unique) => `${survey.id}.${unique}`;

  async function forVisitor(id, token) {
    const survey = await latest(id);
    if (survey.state === 'draft' || survey.state === 'deleting') throw notFound();
    if (!survey.inviteOnly) return { survey };
    const hash = sha256(String(token));
    const invitation = TOKEN.test(token) ? await store.invitation(hash) : undefined;
    if (!invitation || invitation.hash !== hash || invitation.surveyId !== id) {
      throw new AppError(403, 'no_invitation', 'This survey needs a personal invitation link, and this one is not valid. Copy the whole link.');
    }
    return { survey, hash };
  }

  async function view(id, token) {
    const { survey, hash } = await forVisitor(id, token);
    const { title, intro, state, version, inviteOnly, questions } = survey;
    const answered = Boolean(hash) && Boolean(await store.answer(answerKey(survey, hash)));
    return { id, title, state, inviteOnly, answered, ...(state === 'open' && !answered && { intro, version, questions }) };
  }

  async function submit(id, token, body) {
    const { survey, hash } = await forVisitor(id, token);
    const submitId = parseUuid(body.submitId, 'submitId');
    const version = parseNumber(body.version, 'version');
    // The questions that the person saw, even if the editor has changed them since.
    const seen = version === survey.version ? survey : await store.version(id, version);
    if (!seen) throw bad('There is no such version of this survey');
    const row = { key: answerKey(survey, hash || submitId), surveyId: id, version, submitId, answers: parseAnswers(seen.questions, body.answers) };

    // This comes before the check for "open": the first try may have been saved just before the survey closed.
    const earlier = await store.answer(row.key);
    if (earlier) return repeated(earlier, row);
    if (survey.state !== 'open') throw new AppError(409, 'closed', 'This survey is closed');
    await store.assertUniqueColumns();
    // Not exact when many answers arrive together. It keeps a flood from filling the table.
    if (await store.countAnswers(id) >= MAX_ANSWERS) throw new AppError(409, 'full', 'This survey does not take more answers');
    try {
      await store.insertAnswer(row);
      return { created: true, saved: true };
    } catch (err) {
      const saved = await store.answer(row.key);
      if (!saved) throw err;
      return repeated(saved, row);
    }
  }

  // The same submit with the same answers was saved before: the person only missed our reply.
  function repeated(saved, row) {
    if (saved.submitId === row.submitId && saved.version === row.version && same(saved.answers, row.answers)) return { created: false, saved: true };
    throw new AppError(409, 'already_answered', 'An answer was already saved, and it was not changed');
  }

  const get = async (id) => present(await latest(id));
  return { list, get, create, save, setState, remove, invite, invitations, results, csv, view, submit };
}

module.exports = { createSurveys, sha256, isObject };
