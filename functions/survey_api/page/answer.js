const [, base, surveyId] = /^(.*)\/s\/([^/]+)\/?$/.exec(location.pathname);
const url = `${base}/api/public/surveys/${surveyId}`;
// The invitation is behind the #, so the browser does not send it as part of the address.
const invitation = location.hash.slice(1);
const headers = /^[\w-]+$/.test(invitation) ? { 'x-invitation': invitation } : {};
const STORED = `submit-${surveyId}`;
let survey;

// One ID for one filled-in form. It is kept until the server has answered, also when
// the page is loaded again, so sending the form once more cannot save it twice.
function submitId() {
  const id = sessionStorage.getItem(STORED) || crypto.randomUUID();
  sessionStorage.setItem(STORED, id);
  return id;
}

const PRIVACY = {
  open: ['Everyone who has this link can answer, and can answer more than once.',
    'You are not asked for your name. Your answer is stored with the time. The hosting also logs the time and the network address of every request, so the people who run the survey may be able to link an answer to an address. What you write yourself can show who you are, too.'],
  invited: ['This link was made for you and works for one answer.',
    'This survey is not anonymous. Your answer is stored together with your invitation, so the people who run the survey can find out what you answered. The editor also sees whether you have answered.'],
};

function field(question) {
  const name = question.id;
  const required = question.required;
  const choice = (type, value, text) => el('label', { className: 'choice' }, el('input', { type, name, value, required: required && type === 'radio' }), el('span', { textContent: text }));
  const legend = el('legend', { textContent: `${question.text}${required ? '' : ' (optional)'}` });
  if (question.type === 'text') return el('fieldset', {}, legend, el('textarea', { name, required, maxLength: 1000, ariaLabel: question.text }));
  if (question.type === 'rating') {
    return el('fieldset', {}, legend, el('p', { className: 'small', textContent: '1 is the lowest, 5 is the highest' }),
      el('div', { className: 'ratings' }, ...[1, 2, 3, 4, 5].map((n) => choice('radio', n, n))));
  }
  const several = question.type === 'multiple';
  return el('fieldset', {}, legend, ...(several ? [el('p', { className: 'small', textContent: 'Choose all that fit' })] : []),
    ...question.options.map((o) => choice(several ? 'checkbox' : 'radio', o.id, o.text)));
}

function read(form) {
  const data = new FormData(form);
  return Object.fromEntries(survey.questions.flatMap((q) => {
    const all = data.getAll(q.id).filter(Boolean);
    if (!all.length) return [];
    return [[q.id, q.type === 'multiple' ? all : q.type === 'rating' ? Number(all[0]) : all[0]]];
  }));
}

function finish(message) {
  sessionStorage.removeItem(STORED); // what is filled in from now on is a new answer
  $('open').hidden = true;
  notice(message);
  if (survey.inviteOnly) return;
  $('again').hidden = false;
  $('again').replaceChildren(button('Fill it in again', () => location.reload(), true));
}

$('form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  busy(form, async () => {
    const answers = read(form);
    const missing = survey.questions.findIndex((q) => q.required && answers[q.id] === undefined);
    if (missing >= 0) throw new Error(`Question ${missing + 1} needs an answer`);
    try {
      // The version tells the server which questions were on this page.
      await request(`${url}/answers`, headers, { submitId: submitId(), version: survey.version, answers });
    } catch (err) {
      if (err.code !== 'already_answered') throw err;
      return finish('An answer was already saved. It was not changed.');
    }
    return finish('Thank you. Your answers are saved.');
  });
});

async function start() {
  try {
    survey = await (await request(url, headers)).json();
  } catch (err) {
    notice(err.message, true);
    return;
  }
  document.title = survey.title;
  $('title').textContent = survey.title;
  if (survey.answered) return notice('This invitation was already used. The answer is saved.');
  if (survey.state !== 'open') return notice('This survey is closed.');
  $('intro').textContent = survey.intro;
  $('privacy').replaceChildren(...PRIVACY[survey.inviteOnly ? 'invited' : 'open'].map((text) => el('p', { textContent: text })));
  $('questions').replaceChildren(...survey.questions.map(field));
  $('open').hidden = false;
}
start();
