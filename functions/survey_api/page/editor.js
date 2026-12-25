const BASE = location.pathname.replace(/\/+$/, '');
const TYPES = { single: 'One choice', multiple: 'Several choices', rating: 'Rating from 1 to 5', text: 'Short text' };
let key = sessionStorage.getItem('editor-key');
let survey; // what the server has. Undefined for a new survey
let draftKey;
let dirty = false;

const api = (path, body) => request(`${BASE}/api/surveys${path}`, { 'x-editor-key': key }, body);
const json = async (path, body) => (await api(path, body)).json();
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

function show(section) {
  for (const id of ['key-form', 'overview', 'detail']) $(id).hidden = id !== section;
  $('forget').hidden = section === 'key-form';
}

async function openOverview() {
  const { surveys } = await json('');
  sessionStorage.setItem('editor-key', key);
  $('surveys').replaceChildren(...(surveys.length ? surveys.map((s) => el('li', {},
    el('p', { className: 'top' }, el('strong', { textContent: s.title }), el('span', { textContent: s.state === 'deleting' ? 'delete not finished' : s.state })),
    el('p', { className: 'small', textContent: s.inviteOnly ? 'Invitation only' : 'Everyone with the link' }),
    button('Open', (event) => busy(event.target.parentNode, () => openSurvey(s.id)), true)))
    : [el('li', { textContent: 'No surveys yet.' })]));
  show('overview');
}

// ---- questions ----

function optionRow(text = '') {
  const row = el('div', { className: 'row option' });
  const input = el('input', { value: text, maxLength: 200, ariaLabel: 'Option', required: true });
  input.className = 'option-text';
  row.append(input, button('Remove option', () => { row.remove(); changed(); }, true));
  return row;
}

function questionBox(question = { type: 'single', text: '', required: false, options: [] }) {
  const box = el('fieldset', { className: 'question' });
  const type = el('select', { className: 'type' }, ...Object.entries(TYPES).map(([value, text]) => new Option(text, value)));
  type.value = question.type;
  const options = el('div', { className: 'options' }, ...(question.options?.length ? question.options.map((o) => optionRow(o.text)) : [optionRow(), optionRow()]));
  const add = button('Add an option', () => { options.append(optionRow()); changed(); }, true);
  const update = () => {
    const needed = ['single', 'multiple'].includes(type.value);
    options.hidden = add.hidden = !needed;
    // A hidden field that is required would block the form.
    options.querySelectorAll('input').forEach((i) => { i.disabled = !needed; });
  };
  type.addEventListener('change', update);
  const move = (up) => {
    const other = up ? box.previousElementSibling : box.nextElementSibling;
    if (other) other[up ? 'before' : 'after'](box);
    changed();
  };
  box.append(el('legend'),
    el('label', {}, 'Question', el('input', { className: 'text', value: question.text, maxLength: 300, required: true })),
    el('label', {}, 'Type', type), options, add,
    el('label', { className: 'choice' }, el('input', { type: 'checkbox', className: 'required', checked: question.required }), el('span', { textContent: 'An answer is required' })),
    el('div', { className: 'row' }, button('Up', () => move(true), true), button('Down', () => move(false), true), button('Remove question', () => { box.remove(); changed(); }, true)));
  update();
  return box;
}

const readQuestions = () => [...document.querySelectorAll('.question')].map((box) => {
  const type = box.querySelector('.type').value;
  return {
    type, text: box.querySelector('.text').value, required: box.querySelector('.required').checked,
    ...(['single', 'multiple'].includes(type) && { options: [...box.querySelectorAll('.option-text')].map((i) => i.value) }),
  };
});

function number() {
  document.querySelectorAll('.question legend').forEach((legend, i) => { legend.textContent = `Question ${i + 1}`; });
}
function changed() {
  dirty = true;
  number();
}

// ---- one survey ----

function render() {
  const form = $('survey-form').elements;
  form.title.value = survey?.title || '';
  form.intro.value = survey?.intro || '';
  $('access').hidden = Boolean(survey);
  $('questions').replaceChildren(...(survey ? survey.questions : [undefined]).map((q) => questionBox(q)));
  number();
  dirty = false;
  $('version-note').textContent = survey && survey.state !== 'draft'
    ? `This is version ${survey.version}. If you change the title, the introduction or a question, a new version starts. Each version has its own totals, and answers stay with the version that people saw.` : '';
  $('invite').hidden = !survey?.inviteOnly;
  $('results').hidden = !survey || survey.state === 'draft';
  $('danger').hidden = !survey || survey.state === 'open';
  $('survey-form').hidden = survey?.state === 'deleting';
  $('links').replaceChildren();
  $('delete-form').reset();
  renderStatus();
  show('detail');
}

function renderStatus() {
  if (!survey) return $('status').replaceChildren();
  const link = `${location.origin}${BASE}/s/${survey.id}`;
  const text = {
    draft: 'Draft. Nobody can see it yet.', open: 'Open. People can answer.', closed: 'Closed. Nobody can answer.',
    deleting: 'The delete did not finish. Delete it again below.',
  }[survey.state];
  const nodes = [el('p', {}, el('strong', { textContent: text }))];
  if (survey.state !== 'deleting') {
    nodes.push(survey.state === 'open' ? button('Close survey', (e) => setState(e, 'closed')) : button(survey.state === 'draft' ? 'Open survey' : 'Open again', (e) => setState(e, 'open')));
    nodes.push(survey.inviteOnly
      ? el('p', { className: 'small', textContent: 'One answer for each invitation link. Answers are stored with the invitation, so this survey is not anonymous.' })
      : el('div', {}, el('p', { className: 'box', textContent: link }),
        el('p', { className: 'small', textContent: 'Everyone with this link can answer, and the same person can answer twice. Use invitations if that matters. Do not promise that it is anonymous: Catalyst logs the time and the network address of every request.' })));
  }
  return $('status').replaceChildren(...nodes);
}

function setState(event, state) {
  busy($('detail'), async () => {
    if (dirty) throw new Error('Save your changes first.');
    survey = await json(`/${survey.id}/state`, { revision: survey.revision, state });
    render();
    notice(state === 'open' ? 'The survey is open.' : 'The survey is closed.');
    await loadMore();
  });
}

async function openSurvey(id) {
  survey = await json(`/${id}`);
  notice('');
  render();
  await loadMore();
}

async function loadMore() {
  if (survey.inviteOnly) await loadInvitations();
  if (!$('results').hidden) await loadResults();
}

async function loadInvitations() {
  const { invitations } = await json(`/${survey.id}/invitations`);
  $('invitations').replaceChildren(...invitations.map((i) => el('li', { className: 'top' }, el('span', { textContent: i.label }), el('span', { textContent: i.used ? 'answered' : 'not answered yet' }))));
}

function bar(text, count, total) {
  const share = total ? Math.round((count / total) * 100) : 0;
  return el('div', {}, el('p', { className: 'top' }, el('span', { textContent: text }), el('span', { textContent: `${count} (${share}%)` })),
    el('meter', { min: 0, max: 100, value: share, ariaLabel: `${text}: ${share}%` }));
}

async function loadResults(version = survey.version) {
  const results = await json(`/${survey.id}/results?version=${version}`);
  const versions = [...new Set([...results.versions.map((v) => v.version), survey.version])].sort((a, b) => a - b);
  const nodes = [];
  if (versions.length > 1) {
    const select = el('select', { onchange: () => busy($('results'), () => loadResults(Number(select.value))) },
      ...versions.map((v) => new Option(`Version ${v} (${plural(results.versions.find((x) => x.version === v)?.answers || 0, 'answer')})`, v)));
    select.value = version;
    nodes.push(el('label', {}, 'Version of the questions', select));
  }
  nodes.push(el('p', { textContent: plural(results.answers, 'answer') }));
  for (const question of results.questions) {
    nodes.push(el('h3', { textContent: question.text }), el('p', { className: 'small', textContent: `${plural(question.answered, 'person').replace('persons', 'people')} answered this` }));
    if (question.options) nodes.push(...question.options.map((o) => bar(o.text, o.count, question.answered)));
    if (question.ratings) {
      if (question.answered) nodes.push(el('p', { textContent: `Average ${question.average}` }));
      nodes.push(...question.ratings.map((r) => bar(String(r.rating), r.count, question.answered)));
    }
    if (question.texts) {
      nodes.push(el('ul', { className: 'list' }, ...question.texts.map((text) => el('li', { className: 'lines', textContent: text }))));
      if (question.answered > question.texts.length) nodes.push(el('p', { className: 'small', textContent: `The first ${question.texts.length} are shown. The CSV has all of them.` }));
    }
  }
  nodes.push(el('div', { className: 'row' },
    button('Refresh', () => busy($('results'), () => loadResults(version)), true),
    button('Download CSV', () => busy($('results'), () => download(version)), true)));
  $('totals').replaceChildren(...nodes);
}

async function download(version) {
  const response = await api(`/${survey.id}/csv?version=${version}`);
  const link = el('a', { href: URL.createObjectURL(await response.blob()), download: `survey-${survey.id}-version-${version}.csv` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

$('survey-form').addEventListener('input', () => { dirty = true; });
$('add').addEventListener('click', () => {
  $('questions').append(questionBox());
  changed();
});
$('survey-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget.elements;
  busy($('detail'), async () => {
    const content = { title: form.title.value, intro: form.intro.value, questions: readQuestions() };
    survey = survey ? await json(`/${survey.id}`, { ...content, revision: survey.revision })
      : await json('', { ...content, inviteOnly: form.access.value === 'invited', key: draftKey });
    render();
    notice('Saved.');
    await loadMore();
  });
});

$('invite-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  busy(form, async () => {
    const labels = form.elements.labels.value.split('\n').map((line) => line.trim()).filter(Boolean);
    const { invitations } = await json(`/${survey.id}/invitations`, { labels });
    form.reset();
    $('links').replaceChildren(el('p', { textContent: 'Copy these links now. They are shown only once.' }),
      el('ul', { className: 'list box' }, ...invitations.map((i) => el('li', {}, el('strong', { textContent: i.label }), el('br'), `${location.origin}${BASE}/s/${survey.id}#${i.token}`))));
    await loadInvitations();
  });
});

$('delete-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  busy(form, async () => {
    try {
      await api(`/${survey.id}/delete`, { revision: survey.revision, title: form.elements.title.value });
    } catch (err) {
      if (err.status !== 404) throw err; // 404: an earlier try has finished
    }
    dirty = false;
    await openOverview();
    notice('Deleted.');
  });
});

const leave = () => !dirty || confirm('Leave without saving your changes?');
$('new').addEventListener('click', () => {
  survey = undefined;
  draftKey = crypto.randomUUID();
  notice('');
  render();
});
$('back').addEventListener('click', () => {
  if (!leave()) return;
  dirty = false;
  notice('');
  busy($('detail'), openOverview);
});
window.addEventListener('beforeunload', (event) => { if (dirty) event.preventDefault(); });
$('forget').addEventListener('click', () => {
  if (!leave()) return;
  dirty = false;
  sessionStorage.removeItem('editor-key');
  location.reload();
});

$('key-form').addEventListener('submit', (event) => {
  event.preventDefault();
  key = new FormData(event.currentTarget).get('key').trim();
  start();
});
async function start() {
  notice('');
  if (!key) return show('key-form');
  try {
    // A key with other characters in it cannot be a header, and is wrong anyway.
    if (!/^[\w-]+$/.test(key)) throw Object.assign(new Error('Wrong or missing editor key'), { status: 401 });
    await openOverview();
  } catch (err) {
    if (err.status === 401) sessionStorage.removeItem('editor-key');
    show('key-form');
    notice(err.message, true);
  }
  return undefined;
}
start();
