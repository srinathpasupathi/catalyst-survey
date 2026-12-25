'use strict';
const $ = (id) => document.getElementById(id);

// Everything from the server is added as text, never as HTML.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
const button = (text, onclick, plain) => el('button', { type: 'button', textContent: text, onclick, className: plain ? 'plain' : '' });

function notice(message, isBad = false) {
  $('notice').textContent = message;
  $('notice').classList.toggle('bad', isBad);
  if (message) $('notice').scrollIntoView({ block: 'nearest' });
}

async function request(url, headers, body) {
  let response;
  try {
    response = await fetch(url, {
      method: body ? 'POST' : 'GET', headers: { ...headers, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error('No connection to the server. Please try again.');
  }
  if (!response.ok) {
    // Catalyst can answer 429 before the function runs. That is not our JSON.
    const { error, message } = await response.json().catch(() => ({}));
    throw Object.assign(new Error((error && message) || 'The server is busy. Please try again.'), { status: response.status, code: error });
  }
  return response;
}

async function busy(container, action) {
  const buttons = [...container.querySelectorAll('button')];
  buttons.forEach((b) => { b.disabled = true; });
  try {
    await action();
  } catch (err) {
    notice(err.message, true);
  } finally {
    buttons.forEach((b) => { b.disabled = false; });
  }
}
