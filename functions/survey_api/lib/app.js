'use strict';
// Routes, the editor key, body parsing and error answers.
const crypto = require('node:crypto');
const { AppError, bad } = require('./errors');
const { createSurveys, sha256, isObject } = require('./surveys');
const { editorPage, answerPage } = require('./page');

const MAX_BODY_BYTES = 128 * 1024;

function createHandler({ getStore, editorKeyHash, now, log = console }) {
  return async (req, res) => {
    try {
      const url = new URL(req.url, 'http://local');
      const parts = url.pathname.split('/').filter(Boolean);
      const query = Object.fromEntries(url.searchParams);
      const isGet = req.method === 'GET';

      if (isGet && !parts.length) return sendPage(res, editorPage);
      if (isGet && parts.length === 2 && parts[0] === 's') return sendPage(res, answerPage);
      if (parts[0] !== 'api') throw noRoute();
      const surveys = async () => createSurveys({ store: await getStore(req), now });

      // Everyone may call these. The invitation is a header, so it does not end up in an address.
      if (parts[1] === 'public' && parts[2] === 'surveys') {
        const token = String(req.headers['x-invitation'] || '');
        if (isGet && parts.length === 4) return send(res, 200, await (await surveys()).view(parts[3], token));
        if (req.method === 'POST' && parts.length === 5 && parts[4] === 'answers') {
          const body = await readJson(req);
          const { created, ...result } = await (await surveys()).submit(parts[3], token, body);
          return send(res, created ? 201 : 200, result);
        }
        throw noRoute();
      }

      assertEditor(req, editorKeyHash);
      if (parts[1] !== 'surveys' || parts.length > 4) throw noRoute();
      const [, , id, action] = parts;
      if (isGet) {
        const all = await surveys();
        if (!id) return send(res, 200, await all.list());
        if (!action) return send(res, 200, await all.get(id));
        if (action === 'results') return send(res, 200, await all.results(id, query));
        if (action === 'invitations') return send(res, 200, await all.invitations(id));
        if (action === 'csv') {
          const { name, text } = await all.csv(id, query);
          res.writeHead(200, { ...HEADERS, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"` });
          return res.end(text);
        }
      }
      if (req.method === 'POST') {
        const run = { '': 'save', state: 'setState', invitations: 'invite', delete: 'remove' }[action || ''];
        if (!run) throw noRoute();
        const body = await readJson(req);
        const all = await surveys();
        if (!id) return send(res, 201, await all.create(body));
        return send(res, run === 'invite' ? 201 : 200, await all[run](id, body));
      }
      throw noRoute();
    } catch (err) {
      if (err instanceof AppError) return send(res, err.status, { error: err.code, message: err.message });
      // Chosen fields only: an SDK error can hold the request headers. Never send this to the caller.
      // When the SDK cannot read a reply, the message has the whole reply in it, and that can be answers.
      const message = /UNPARSABLE/.test(err?.code) ? '(message left out)' : err?.message;
      log.error(`survey_api failed: ${err?.statusCode || ''} ${err?.code || ''} ${message}`);
      if (err?.statusCode === 429) {
        res.setHeader('Retry-After', '2');
        return send(res, 503, { error: 'busy', message: 'Too many requests at the moment. It is safe to try again.' });
      }
      return send(res, 500, { error: 'server_error', message: 'Something went wrong. It is safe to try again.' });
    }
  };
}

const noRoute = () => new AppError(404, 'not_found', 'No such route');

function assertEditor(req, editorKeyHash) {
  if (!/^[0-9a-f]{64}$/.test(editorKeyHash || '')) throw new AppError(503, 'not_configured', 'EDITOR_KEY_HASH is not set, so the editor is closed');
  const given = sha256(String(req.headers['x-editor-key'] || ''));
  if (!crypto.timingSafeEqual(Buffer.from(given, 'hex'), Buffer.from(editorKeyHash, 'hex'))) {
    throw new AppError(401, 'unauthorized', 'Wrong or missing editor key');
  }
}

async function readJson(req) {
  // A form on another site cannot send this content type.
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) throw new AppError(415, 'not_json', 'Send Content-Type: application/json');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES) throw new AppError(413, 'too_large', 'Body is too large');
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw bad('Body is not valid JSON');
  }
  if (!isObject(body)) throw bad('Body must be a JSON object');
  return body;
}

const HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
function send(res, status, body) {
  res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
function sendPage(res, { html, headers }) {
  res.writeHead(200, { ...HEADERS, ...headers });
  res.end(html);
}

module.exports = { createHandler };
