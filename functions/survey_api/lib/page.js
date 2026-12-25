'use strict';
// Puts each page together into one HTML answer, so the function needs no web client
// and the browser runs only our script (by its hash) and nothing else.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', 'page', name), 'utf8');
const hash = (text) => `'sha256-${crypto.createHash('sha256').update(text).digest('base64')}'`;
const style = read('style.css');
const common = read('common.js');

function build(name) {
  const script = `${common}\n${read(`${name}.js`)}`;
  return {
    html: read(`${name}.html`).replace('/*style*/', () => style).replace('/*script*/', () => script),
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': `default-src 'none'; script-src ${hash(script)}; style-src ${hash(style)}; connect-src 'self'; `
        + "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  };
}

module.exports = { editorPage: build('editor'), answerPage: build('answer') };
