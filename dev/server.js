'use strict';
// npm run dev: the function on this computer with a fake Catalyst behind it.
// Data is in memory, so it only listens on 127.0.0.1 and must never be deployed.
const http = require('node:http');
const crypto = require('node:crypto');
const { createFakeCatalyst, CATALYST_HEADERS } = require('./fake-catalyst');
const { TABLES } = require('./fixtures');

const PORT = Number(process.env.PORT || 3000);
const BASE = '/server/survey_api';

const example = (inviteOnly) => ({
  key: crypto.randomUUID(), inviteOnly, title: inviteOnly ? 'Team day (invitation only)' : 'How was the workshop?',
  intro: 'It takes about one minute.',
  questions: [
    { type: 'rating', text: 'How useful was it?', required: true },
    { type: 'single', text: 'How was the pace?', options: ['Too slow', 'Just right', 'Too fast'] },
    { type: 'multiple', text: 'What should we do next time?', options: ['More examples', 'More time for questions', 'Smaller groups'] },
    { type: 'text', text: 'Anything else?' },
  ],
});

async function main() {
  const fake = createFakeCatalyst({ tables: TABLES });
  await fake.start();
  const editorKey = crypto.randomBytes(32).toString('base64url');
  process.env.EDITOR_KEY_HASH = crypto.createHash('sha256').update(editorKey).digest('hex');
  const api = require('../functions/survey_api');

  const server = http.createServer((req, res) => {
    if (!req.url.startsWith(BASE)) return res.writeHead(302, { Location: `${BASE}/` }).end();
    req.url = req.url.slice(BASE.length).replace(/^(?!\/)/, '/');
    Object.assign(req.headers, CATALYST_HEADERS);
    return api(req, res);
  });
  await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}${BASE}`;
  const post = async (path, body) => (await fetch(`${url}/api/surveys${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-editor-key': editorKey }, body: JSON.stringify(body),
  })).json();
  console.log(`Editor:      ${url}/\nEditor key:  ${editorKey}`);
  const open = await post('', example(false));
  await post(`/${open.id}/state`, { revision: 1, state: 'open' });
  console.log(`Open survey: ${url}/s/${open.id}`);
  const invited = await post('', example(true));
  await post(`/${invited.id}/state`, { revision: 1, state: 'open' });
  const { invitations } = await post(`/${invited.id}/invitations`, { labels: ['Emma Example', 'Tom Example'] });
  for (const { label, token } of invitations) console.log(`Invitation:  ${url}/s/${invited.id}#${token} (${label})`);
}

main();
