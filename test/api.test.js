'use strict';
// The real handler and the real @zcatalyst packages, against a fake Catalyst API.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createFakeCatalyst, CATALYST_HEADERS } = require('../dev/fake-catalyst');
const { TABLES } = require('../dev/fixtures');
const { createHandler } = require('../functions/survey_api/lib/app');

const FUNCTION = path.join(__dirname, '../functions/survey_api');
const STORE = require.resolve('../functions/survey_api/lib/store');
const KEY = 'test-editor-key';
const uuid = () => crypto.randomUUID();
const logged = [];
let tables;
let fake;
let server;
let base;
let editorKeyHash;

before(async () => {
  tables = structuredClone(TABLES);
  fake = createFakeCatalyst({ tables });
  await fake.start();
  server = http.createServer((req, res) => {
    Object.assign(req.headers, CATALYST_HEADERS);
    // Loaded for each request: tests can throw away what it remembers.
    createHandler({ getStore: require(STORE).getStore, editorKeyHash, log: { error: (line) => logged.push(line) } })(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await fake.stop();
});
beforeEach(() => {
  editorKeyHash = crypto.createHash('sha256').update(KEY).digest('hex');
  fake.intercept = async () => undefined;
  for (const name of Object.keys(fake.rows)) fake.rows[name] = [];
  logged.length = 0;
});

async function call(method, route, body, headers = {}) {
  const response = await fetch(base + route, {
    method, headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers },
    body: typeof body === 'string' ? body : body && JSON.stringify(body),
  });
  const text = Buffer.from(await response.arrayBuffer()).toString('utf8');
  return { status: response.status, headers: response.headers, body: text.startsWith('{') ? JSON.parse(text) : text };
}
const editor = (route, body) => call(body ? 'POST' : 'GET', `/api/surveys${route}`, body, { 'x-editor-key': KEY });
async function ok(promise) {
  const answer = await promise;
  assert.ok(answer.status < 300, `${answer.status} ${JSON.stringify(answer.body)}`);
  return answer.body;
}

const QUESTIONS = [
  { type: 'single', text: 'Pace?', options: ['Slow', 'Good', 'Fast'], required: true },
  { type: 'multiple', text: 'Topics?', options: ['Data', 'Mail', 'Jobs'] },
  { type: 'rating', text: 'Overall?' },
  { type: 'text', text: 'Comments?' },
];
const draft = (more = {}) => ok(editor('', { key: uuid(), title: 'Workshop', intro: 'Hello', questions: QUESTIONS, inviteOnly: false, ...more }));
async function opened(more) {
  const survey = await draft(more);
  return ok(editor(`/${survey.id}/state`, { revision: 1, state: 'open' }));
}
async function invited(count = 1) {
  const survey = await opened({ inviteOnly: true });
  const { invitations } = await ok(editor(`/${survey.id}/invitations`, { labels: Array.from({ length: count }, (_, i) => `Guest ${i + 1}`) }));
  return { survey, tokens: invitations.map((i) => i.token) };
}
const submit = (survey, answers = { q1: 'o1' }, { token, submitId = uuid(), version = survey.version } = {}) => call('POST',
  `/api/public/surveys/${survey.id}/answers`, { submitId, version, answers }, token ? { 'x-invitation': token } : {});
const results = (survey, version) => ok(editor(`/${survey.id}/results${version ? `?version=${version}` : ''}`));
const count = (answers, status) => answers.filter((a) => a.status === status).length;
const isAnswer = ({ method, path: p }) => method === 'POST' && p === '/table/SurveyAnswers/row';
const isRevision = ({ method, path: p }) => method === 'POST' && p === '/table/SurveyRevisions/row';

// Holds back every matching insert until `wanted` callers have read and want to write.
function writeTogether(wanted, matches = isAnswer) {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let waiting = 0;
  fake.intercept = async (c) => {
    if (matches(c) && waiting < wanted) { if (++waiting === wanted) release(); await gate; }
  };
}
// Does the work and loses the answer, `times` times.
function loseReply(matches, times = 1) {
  let left = times;
  fake.intercept = async (c) => (matches(c) && left-- > 0 ? 'drop' : undefined);
}

test('main path: write, open, answer, totals', async () => {
  const survey = await opened();
  const seen = await ok(call('GET', `/api/public/surveys/${survey.id}`));
  assert.equal(seen.questions.length, 4);
  assert.equal((await submit(survey, { q1: 'o2', q2: ['o3', 'o1'], q3: 4, q4: 'Good\r\nday' })).status, 201);
  assert.equal((await submit(survey, { q1: 'o2', q3: 5 })).status, 201);
  const { answers, questions } = await results(survey);
  assert.equal(answers, 2);
  assert.deepEqual(questions[0].options.map((o) => o.count), [0, 2, 0]);
  assert.deepEqual(questions[1].options.map((o) => o.count), [1, 0, 1]);
  assert.equal(questions[1].answered, 1);
  assert.equal(questions[2].average, 4.5);
  assert.deepEqual(questions[3].texts, ['Good\nday']);
});

test('20 different submits at once with one invitation give one answer', async () => {
  for (let round = 0; round < 3; round++) {
    const { survey, tokens: [token] } = await invited();
    writeTogether(20);
    const answers = await Promise.all(Array.from({ length: 20 }, (_, i) => submit(survey, { q1: `o${(i % 3) + 1}` }, { token })));
    assert.equal(count(answers, 201), 1);
    assert.equal(count(answers, 409), 19);
    assert.ok(answers.every((a) => a.status === 201 || a.body.error === 'already_answered'));
    assert.equal((await results(survey)).answers, 1);
  }
});

test('the same submit 20 times at once is one answer, and nobody gets an error', async () => {
  const { survey, tokens: [token] } = await invited();
  const open = await opened();
  for (const [target, more] of [[survey, { token }], [open, {}]]) {
    writeTogether(20);
    const submitId = uuid();
    const answers = await Promise.all(Array.from({ length: 20 }, () => submit(target, { q1: 'o1' }, { ...more, submitId })));
    assert.equal(count(answers, 201), 1);
    assert.equal(count(answers, 200), 19);
    assert.equal((await results(target)).answers, 1);
  }
});

test('an answer whose reply got lost is recognised when it is sent again', async () => {
  const { survey, tokens: [token] } = await invited();
  const submitId = uuid();
  // Once: the SDK sends the insert again by itself and gets a duplicate of its own row.
  loseReply(isAnswer, 1);
  assert.ok((await submit(survey, { q1: 'o1' }, { token, submitId })).status < 300);
  assert.equal(fake.rows.SurveyAnswers.length, 1);
  // The person presses the button again.
  fake.intercept = async () => undefined;
  const again = await submit(survey, { q1: 'o1' }, { token, submitId });
  assert.deepEqual([again.status, again.body.saved], [200, true]);
  // And after the survey was closed.
  await ok(editor(`/${survey.id}/state`, { revision: 2, state: 'closed' }));
  assert.equal((await submit(survey, { q1: 'o1' }, { token, submitId })).status, 200);
  assert.equal((await submit(survey, { q1: 'o1' }, { token })).status, 409);
  assert.equal(fake.rows.SurveyAnswers.length, 1);
});

test('the same submit ID with other answers does not say that they were saved', async () => {
  const survey = await opened();
  const submitId = uuid();
  await submit(survey, { q1: 'o1' }, { submitId });
  const changed = await submit(survey, { q1: 'o2' }, { submitId });
  assert.deepEqual([changed.status, changed.body.error], [409, 'already_answered']);
  assert.deepEqual((await results(survey)).questions[0].options.map((o) => o.count), [1, 0, 0]);
});

test('without invitations a person can answer twice, and the page says so', async () => {
  const survey = await opened();
  assert.equal((await submit(survey)).status, 201);
  assert.equal((await submit(survey)).status, 201);
  assert.equal((await results(survey)).answers, 2);
  const { body: page } = await call('GET', `/s/${survey.id}`);
  assert.match(page, /can answer more than once/);
  assert.match(page, /logs the time and the network address of every request/);
  assert.match(page, /This survey is not anonymous/);
});

test('a wrong, foreign or missing invitation is refused and shows no questions', async () => {
  const { survey, tokens: [token] } = await invited();
  const other = await invited();
  for (const wrong of [undefined, 'inv_x', token.toUpperCase(), other.tokens[0], `inv_${'a'.repeat(32)}`]) {
    const headers = wrong ? { 'x-invitation': wrong } : {};
    const view = await call('GET', `/api/public/surveys/${survey.id}`, undefined, headers);
    assert.deepEqual([view.status, view.body.error, view.body.questions], [403, 'no_invitation', undefined]);
    assert.equal((await submit(survey, { q1: 'o1' }, { token: wrong })).status, 403);
  }
  assert.equal(fake.rows.SurveyAnswers.length, 0);
  assert.ok(!JSON.stringify(fake.rows).includes(token), 'only the hash is stored');
});

test('the editor sees which invitations were used, and a used one shows no questions', async () => {
  const { survey, tokens } = await invited(2);
  await submit(survey, { q1: 'o1' }, { token: tokens[1] });
  const { invitations } = await ok(editor(`/${survey.id}/invitations`));
  assert.deepEqual(invitations.map((i) => [i.label, i.used]), [['Guest 1', false], ['Guest 2', true]]);
  const view = await ok(call('GET', `/api/public/surveys/${survey.id}`, undefined, { 'x-invitation': tokens[1] }));
  assert.deepEqual([view.answered, view.questions], [true, undefined]);
});

test('invitations: a lost reply works, and an open survey has none', async () => {
  const survey = await opened({ inviteOnly: true });
  loseReply(({ method, path: p }) => method === 'POST' && p === '/table/SurveyInvitations/row');
  const { invitations } = await ok(editor(`/${survey.id}/invitations`, { labels: ['A', 'B'] }));
  assert.equal(fake.rows.SurveyInvitations.length, 2);
  assert.equal((await submit(survey, { q1: 'o1' }, { token: invitations[0].token })).status, 201);
  const open = await opened();
  assert.equal((await editor(`/${open.id}/invitations`, { labels: ['A'] })).body.error, 'not_invite_only');
  assert.equal((await editor(`/${survey.id}/invitations`, { labels: [''] })).status, 400);
});

test('answers belong to the questions that the person saw', async () => {
  const survey = await opened();
  await submit(survey, { q1: 'o1' });
  // The editor turns the options round while someone has the old page open.
  const questions = [{ type: 'single', text: 'Pace?', options: ['Fast', 'Good', 'Slow'] }];
  const changed = await ok(editor(`/${survey.id}`, { revision: 2, title: 'Workshop', intro: 'Hello', questions }));
  assert.deepEqual([changed.version, changed.state], [2, 'open']);
  assert.equal((await submit(survey, { q1: 'o1', q3: 2 }, { version: 1 })).status, 201);
  assert.equal((await submit(changed, { q1: 'o1' })).status, 201);
  assert.equal((await submit(changed, { q1: 'o1', q3: 2 })).status, 400, 'version 2 has no question 3');
  assert.equal((await submit(changed, { q1: 'o1' }, { version: 3 })).status, 400);

  const first = await results(survey, 1);
  assert.deepEqual(first.questions[0].options.map((o) => [o.text, o.count]), [['Slow', 2], ['Good', 0], ['Fast', 0]]);
  const second = await results(survey, 2);
  assert.deepEqual(second.questions[0].options.map((o) => [o.text, o.count]), [['Fast', 1], ['Good', 0], ['Slow', 0]]);
  assert.deepEqual(second.versions, [{ version: 1, answers: 2 }, { version: 2, answers: 1 }]);
});

test('opening and closing, or saving the same content, starts no new version', async () => {
  const survey = await opened();
  const closed = await ok(editor(`/${survey.id}/state`, { revision: 2, state: 'closed' }));
  const saved = await ok(editor(`/${survey.id}`, { revision: 3, title: 'Workshop', intro: 'Hello', questions: QUESTIONS }));
  assert.deepEqual([closed.version, saved.version, saved.revision], [1, 1, 4]);
});

test('two changes based on the same revision: one is saved, the other is told', async () => {
  const survey = await opened();
  writeTogether(2, isRevision);
  const save = (title) => editor(`/${survey.id}`, { revision: 2, title, intro: '', questions: QUESTIONS });
  const answers = await Promise.all([save('Tab one'), save('Tab two')]);
  assert.deepEqual(answers.map((a) => a.status).sort(), [200, 409]);
  assert.equal(answers.find((a) => a.status === 409).body.error, 'changed_elsewhere');
  const { title } = await ok(editor(`/${survey.id}`));
  assert.equal(title, answers.find((a) => a.status === 200).body.title);
  assert.equal((await save('An old tab')).status, 409);
});

test('lost replies while creating and saving make no second survey and no second version', async () => {
  const key = uuid();
  const body = { key, title: 'Once', questions: QUESTIONS, inviteOnly: false };
  loseReply(isRevision);
  const survey = await ok(editor('', body));
  assert.equal((await ok(editor('', body))).id, survey.id);
  assert.equal((await editor('', { ...body, title: 'Other' })).body.error, 'key_reused');
  assert.equal((await ok(editor(''))).surveys.length, 1);
  const change = { revision: 1, title: 'Twice', questions: QUESTIONS };
  const first = await ok(editor(`/${survey.id}`, change));
  assert.deepEqual(await ok(editor(`/${survey.id}`, change)), first);
  assert.equal(fake.rows.SurveyRevisions.length, 2);
});

test('a draft is hidden, a closed survey takes no answers', async () => {
  const survey = await draft();
  assert.equal((await call('GET', `/api/public/surveys/${survey.id}`)).status, 404);
  assert.equal((await submit(survey)).status, 404);
  assert.equal((await editor(`/${survey.id}/state`, { revision: 1, state: 'closed' })).status, 409);
  await ok(editor(`/${survey.id}/state`, { revision: 1, state: 'open' }));
  await ok(editor(`/${survey.id}/state`, { revision: 2, state: 'closed' }));
  const view = await ok(call('GET', `/api/public/surveys/${survey.id}`));
  assert.deepEqual([view.state, view.questions], ['closed', undefined]);
  assert.equal((await submit(survey)).body.error, 'closed');
  assert.equal(fake.rows.SurveyAnswers.length, 0);
});

test('wrong answers are refused', async () => {
  const survey = await opened();
  const wrong = [{}, null, [], 'x', { q1: 'o9' }, { q1: ['o1'] }, { q2: ['o1'] }, { q1: 'o1', q2: 'o1' }, { q1: 'o1', q2: ['o4'] }, { q1: 'o1', q3: 6 }, { q1: 'o1', q3: '5' },
    { q1: 'o1', q3: 1.5 }, { q1: 'o1', q4: 5 }, { q1: 'o1', q4: 'x'.repeat(1001) }, { q1: 'o1', q9: 'x' }, { q1: 'o1', toString: 'x' }];
  for (const answers of wrong) assert.equal((await submit(survey, answers)).status, 400, JSON.stringify(answers).slice(0, 80));
  assert.equal((await submit(survey, { q1: 'o1' }, { submitId: uuid().toUpperCase() })).status, 400);
  assert.equal((await submit(survey, { q1: 'o1' }, { submitId: "x' OR 1=1" })).status, 400);
  assert.equal(fake.rows.SurveyAnswers.length, 0);
  assert.equal((await submit(survey, { q1: 'o1', q4: 'x'.repeat(1000), q2: [] })).status, 201);
});

test('wrong surveys are refused', async () => {
  const single = { type: 'single', text: 'A', options: ['1', '2'] };
  const wrong = [{ title: '' }, { title: 'x'.repeat(151) }, { intro: 'x'.repeat(1001) }, { questions: [] }, { questions: Array(21).fill(single) }, { questions: [{ type: 'html', text: 'A' }] },
    { questions: [{ ...single, options: ['1'] }] }, { questions: [{ ...single, options: ['1', '1 '] }] }, { questions: [{ ...single, text: ' ' }] }, { questions: [null] },
    { questions: [{ ...single, required: 'yes' }] }, { inviteOnly: 'yes' }, { key: 'x' },
    { questions: Array(20).fill({ ...single, text: 'x'.repeat(300), options: ['1'.repeat(200), '2'.repeat(200)] }) }];
  for (const more of wrong) {
    const { status } = await editor('', { key: uuid(), title: 'T', questions: [single], inviteOnly: false, ...more });
    assert.equal(status, 400, JSON.stringify(more).slice(0, 80));
  }
  assert.equal(fake.rows.SurveyRevisions.length, 0);
});

test('CSV: one row for each answer, and no cell can run as a formula', async () => {
  const survey = await opened({ questions: [...QUESTIONS.slice(0, 3), { type: 'text', text: '=cmd()' }] });
  const texts = ['=1+1', '+1', '-1', '@SUM(A1)', '  =1', '\t=1', 'a;=1+1', 'a\n=1', 'say "hi", ok', '\uFF1D1', 'a-b = c', 'a";"=1+1;b'];
  for (const text of texts) assert.equal((await submit(survey, { q1: 'o2', q2: ['o1', 'o3'], q3: 4, q4: text })).status, 201);
  await submit(survey, { q1: 'o1' });
  const { body, headers } = await editor(`/${survey.id}/csv`);
  assert.match(headers.get('content-type'), /^text\/csv/);
  assert.match(headers.get('content-disposition'), /^attachment; filename="survey-[0-9a-f]{16}-version-1\.csv"$/);
  const lines = body.replace(/^\uFEFF/, '').trimEnd().split('\r\n');
  assert.equal(lines[0], '"Answer","Pace?","Topics? [Data]","Topics? [Mail]","Topics? [Jobs]","Overall?","\'=cmd()"');
  assert.equal(lines.length, 14);
  const cells = lines.slice(1).map((line) => line.split(',').slice(1).join(',')).sort();
  const row = (text) => `"Good","1","0","1","4","${text}"`;
  assert.deepEqual(cells, [...["'=1+1", "'+1", "'-1", "'@SUM(A1)", "'=1", "'=1", "a;'=1+1", "a\n'=1", 'say ""hi"", ok', "'\uFF1D1", 'a-b = c', `a"";""'=1+1;b`].map(row), '"Slow","","","","",""'].sort());
});

test('more than 300 answers and invitations are all counted, exported and deleted', async () => {
  const survey = await opened({ inviteOnly: true });
  for (let i = 0; i < 700; i++) {
    const hash = crypto.createHash('sha256').update(String(i)).digest('hex');
    fake.rows.SurveyAnswers.push({ ROWID: `${i}`, answer_key: `${survey.id}.${hash}`, survey_id: survey.id, version_no: '1', submit_id: uuid(), answers_json: `{"q1":"o${(i % 2) + 1}"}` });
  }
  const { answers, questions } = await results(survey);
  assert.equal(answers, 700);
  assert.deepEqual(questions[0].options.map((o) => o.count), [350, 350, 0]);
  assert.equal((await editor(`/${survey.id}/csv`)).body.trimEnd().split('\r\n').length, 701);

  const other = await opened();
  await submit(other);
  assert.equal((await editor(`/${survey.id}/delete`, { revision: 2, title: 'Workshop' })).body.error, 'wrong_state');
  await ok(editor(`/${survey.id}/state`, { revision: 2, state: 'closed' }));
  assert.equal((await editor(`/${survey.id}/delete`, { revision: 3, title: 'workshop' })).status, 400);
  await ok(editor(`/${survey.id}/delete`, { revision: 3, title: 'Workshop' }));
  assert.equal((await editor(`/${survey.id}`)).status, 404);
  assert.deepEqual(fake.rows.SurveyAnswers.map((r) => r.survey_id), [other.id]);
});

test('a delete that broke off can be repeated, and the survey cannot be opened meanwhile', async () => {
  const survey = await opened();
  await submit(survey);
  await ok(editor(`/${survey.id}/state`, { revision: 2, state: 'closed' }));
  fake.intercept = async ({ body }) => (body?.query?.startsWith('DELETE FROM SurveyInvitations') ? { status: 500, code: 'INTERNAL_SERVER_ERROR' } : undefined);
  assert.equal((await editor(`/${survey.id}/delete`, { revision: 3, title: 'Workshop' })).status, 500);
  fake.intercept = async () => undefined;
  assert.equal((await editor(`/${survey.id}/state`, { revision: 4, state: 'open' })).body.error, 'deleting');
  assert.equal((await call('GET', `/api/public/surveys/${survey.id}`)).status, 404);
  await ok(editor(`/${survey.id}/delete`, { revision: 4, title: 'Workshop' }));
  assert.equal(fake.rows.SurveyRevisions.length, 0);
});

test('a survey stops at 5000 answers', async () => {
  const survey = await opened();
  fake.rows.SurveyAnswers = Array.from({ length: 5000 }, (_, i) => ({ ROWID: `${i}`, answer_key: `x${i}`, survey_id: survey.id, version_no: '1', answers_json: '{}' }));
  assert.equal((await submit(survey)).body.error, 'full');
});

test('the editor routes need the key', async () => {
  const survey = await opened();
  for (const [method, route] of [['GET', ''], ['GET', `/${survey.id}`], ['GET', `/${survey.id}/results`], ['GET', `/${survey.id}/csv`], ['GET', `/${survey.id}/invitations`],
    ['POST', ''], ['POST', `/${survey.id}`], ['POST', `/${survey.id}/state`], ['POST', `/${survey.id}/invitations`], ['POST', `/${survey.id}/delete`]]) {
    const body = method === 'POST' ? {} : undefined;
    assert.equal((await call(method, `/api/surveys${route}`, body)).status, 401, `${method} ${route}`);
    assert.equal((await call(method, `/api/surveys${route}`, body, { 'x-editor-key': `${KEY}x` })).status, 401);
  }
  editorKeyHash = undefined;
  assert.equal((await editor('')).status, 503);
});

test('bodies: only JSON objects of a sensible size', async () => {
  const survey = await opened();
  const route = `/api/public/surveys/${survey.id}/answers`;
  assert.equal((await call('POST', route, '{}', { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await call('POST', route, '{')).status, 400);
  assert.equal((await call('POST', route, '[]')).status, 400);
  assert.equal((await call('POST', route, `"${'x'.repeat(140000)}"`)).status, 413);
  for (const id of ['x', `${survey.id}'`, encodeURIComponent("' OR '1'='1"), survey.id.toUpperCase().replace(/^./, 'A')]) {
    assert.equal((await call('GET', `/api/public/surveys/${id}`)).status, 404);
  }
});

test('a limit of Data Store is answered with 503, other failures with 500 and no details', async () => {
  const survey = await opened();
  fake.intercept = async (c) => (isAnswer(c) ? { status: 429, code: 'TOO_MANY_REQUESTS' } : undefined);
  const busy = await submit(survey);
  assert.deepEqual([busy.status, busy.body.error, busy.headers.get('retry-after')], [503, 'busy', '2']);
  // A SELECT is repeated.
  let refused = 0;
  fake.intercept = async (c) => (c.path === '/query' && refused++ < 2 ? { status: 429, code: 'TOO_MANY_REQUESTS' } : undefined);
  assert.equal((await submit(survey)).status, 201);
  // A missing table gives INVALID_ID too. That must not look like "no such survey".
  fake.intercept = async () => ({ status: 404, code: 'INVALID_ID' });
  const broken = await submit(survey);
  assert.deepEqual([broken.status, broken.body.error], [500, 'server_error']);
  assert.ok(!JSON.stringify(broken.body).includes('INVALID_ID'));
  assert.ok(logged.every((line) => !/oauthtoken|x-zc-/i.test(line)));
});

test('a reply that the SDK could not read does not put answers into the log', async () => {
  const lines = [];
  const handler = createHandler({
    getStore: async () => { throw { statusCode: 200, code: 'UNPARSABLE_RESPONSE', message: 'Raw server response: "a private answer"' }; },
    editorKeyHash, log: { error: (line) => lines.push(line) },
  });
  let status;
  await handler({ url: '/api/public/surveys/0123456789abcdef', method: 'GET', headers: {} }, { writeHead: (s) => { status = s; }, end() {} });
  assert.equal(status, 500);
  assert.match(lines[0], /UNPARSABLE_RESPONSE/);
  assert.ok(!lines[0].includes('private answer'));
});

test('nothing is saved while a unique column is not unique', async () => {
  const survey = await opened();
  tables.SurveyAnswers.answer_key.unique = false;
  delete require.cache[STORE]; // it remembers that the columns were fine
  assert.equal((await submit(survey)).status, 500);
  assert.match(logged.at(-1), /SurveyAnswers\.answer_key must exist and have "Is Unique" ticked/);
  assert.equal(fake.rows.SurveyAnswers.length, 0);
  tables.SurveyAnswers.answer_key.unique = true;
  assert.equal((await submit(survey)).status, 201);
});

test('text from people never becomes HTML', async () => {
  const evil = '<img src=x onerror=alert(1)><script>alert(1)</script>';
  const survey = await opened({ title: evil });
  await submit(survey, { q1: 'o1', q4: evil });
  const answer = await editor(`/${survey.id}/results`);
  assert.equal(answer.body.questions[3].texts[0], evil, 'kept as it was written');
  assert.match(answer.headers.get('content-type'), /^application\/json/);
  assert.equal(answer.headers.get('x-content-type-options'), 'nosniff');
  for (const route of ['/', `/s/${survey.id}`]) {
    const { body, headers } = await call('GET', route);
    assert.ok(!body.includes('onerror'));
    const policy = headers.get('content-security-policy');
    assert.match(policy, /default-src 'none'/);
    assert.ok(!policy.includes('unsafe'));
    const script = /<script>([\s\S]*)<\/script>/.exec(body)[1];
    assert.ok(policy.includes(crypto.createHash('sha256').update(script).digest('base64')), 'the policy allows our own script');
  }
  for (const file of fs.readdirSync(path.join(FUNCTION, 'page')).filter((f) => f.endsWith('.js'))) {
    assert.doesNotMatch(fs.readFileSync(path.join(FUNCTION, 'page', file), 'utf8'), /innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|\beval\b/, file);
  }
});

test('the app and a scope are always passed to the SDK', () => {
  const files = [path.join(FUNCTION, 'index.js'), ...fs.readdirSync(path.join(FUNCTION, 'lib')).map((f) => path.join(FUNCTION, 'lib', f))];
  const code = files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.deepEqual([...code.matchAll(/new Datastore\((.*?)\)/g)].map((m) => m[1]), ['app']);
  assert.deepEqual([...code.matchAll(/zcAuth\.init\((.*?)\)/g)].map((m) => m[1]), ["req, { scope: 'admin' }"]);
});

test('texts in the code fit into the columns', () => {
  const uuidLength = uuid().length;
  assert.ok(16 + 1 + 64 <= TABLES.SurveyAnswers.answer_key.max);
  assert.equal(TABLES.SurveyAnswers.submit_id.max, uuidLength);
  assert.ok(16 + 1 + 7 <= TABLES.SurveyRevisions.revision_key.max);
});
