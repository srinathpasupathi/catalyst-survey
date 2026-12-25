'use strict';
// EDITOR_KEY=... npm run race -- https://YOUR_APP_DOMAIN/server/survey_api
// Checks on your own deployment that one invitation gives one answer, also when
// 20 submits arrive together. It makes a test survey and deletes it at the end.
const crypto = require('node:crypto');

const ROUNDS = 5;
const SUBMITS = 20;
const base = (process.argv[2] || '').replace(/\/+$/, '');
const editor = { 'x-editor-key': process.env.EDITOR_KEY || '' };

async function call(path, headers, body) {
  const response = await fetch(`${base}/api/${path}`, {
    method: body ? 'POST' : 'GET', headers: { ...headers, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

// Catalyst can refuse a request with 429 when many run at once. That answer does
// not come from the function, so nothing was changed.
async function patiently(...args) {
  for (let attempt = 1; ; attempt++) {
    const answer = await call(...args);
    if (answer.status < 300) return answer.body;
    if ((answer.status !== 429 && answer.status < 500) || attempt === 6) {
      throw new Error(`${args[0]} answered ${answer.status} ${answer.body.error || ''} ${answer.body.message || ''}`);
    }
    await new Promise((resolve) => setTimeout(resolve, attempt * 500));
  }
}

async function main() {
  if (!/^https?:\/\//.test(base) || !process.env.EDITOR_KEY) {
    throw new Error('Usage: EDITOR_KEY=... npm run race -- https://YOUR_APP_DOMAIN/server/survey_api');
  }
  const title = `Race test ${crypto.randomBytes(4).toString('hex')}`;
  let survey = await patiently('surveys', editor, { key: crypto.randomUUID(), title, inviteOnly: true, questions: [{ type: 'rating', text: 'Test', required: true }] });
  let problem = false;
  let proven = true;
  try {
    survey = await patiently(`surveys/${survey.id}/state`, editor, { revision: survey.revision, state: 'open' });
    const { invitations } = await patiently(`surveys/${survey.id}/invitations`, editor, { labels: Array.from({ length: ROUNDS * 2 }, (_, i) => `Test ${i + 1}`) });
    let expected = 0;
    for (const [i, { token }] of invitations.entries()) {
      const again = i % 2 === 1; // every second round sends the same submit 20 times
      const id = crypto.randomUUID();
      const answers = await Promise.all(Array.from({ length: SUBMITS }, (_, n) => call(`public/surveys/${survey.id}/answers`, { 'x-invitation': token },
        { submitId: again ? id : crypto.randomUUID(), version: 1, answers: { q1: again ? 3 : (n % 5) + 1 } })));
      const count = (test) => answers.filter(test).length;
      const saved = count((a) => a.status === 201);
      const repeated = count((a) => a.status === 200);
      const refused = count((a) => a.body.error === 'already_answered');
      const throttled = count((a) => a.status === 429 || a.status === 503);
      const other = SUBMITS - saved - repeated - refused - throttled;
      if (saved || repeated) expected++;
      const total = (await patiently(`surveys/${survey.id}/results`, editor)).answers;
      console.log(`Invitation ${i + 1}, ${again ? 'the same submit' : 'different submits'} ${SUBMITS} times at once: ${saved} saved, ${repeated} recognised, `
        + `${refused} refused, ${throttled} stopped by a limit (429 or 503), ${other} other. ${total} answers in the results, ${expected} expected`);
      if (total !== expected || saved > 1 || (!again && repeated)) problem = true;
      if (other || saved + repeated + refused < 2) proven = false;
    }
  } finally {
    const { revision, state } = await patiently(`surveys/${survey.id}`, editor);
    if (state === 'open') survey = await patiently(`surveys/${survey.id}/state`, editor, { revision, state: 'closed' });
    await patiently(`surveys/${survey.id}/delete`, editor, { revision: survey.revision, title });
  }
  if (problem) console.log('PROBLEM: an invitation did not give exactly one answer');
  else console.log(proven ? 'OK: one answer for each invitation' : 'NOT PROVEN: too few clear answers, run it again');
  process.exitCode = proven && !problem ? 0 : 1;
}

main().catch((err) => { console.error(err.message); process.exitCode = 1; });
