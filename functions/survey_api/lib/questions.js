'use strict';
// What a survey and an answer may look like. No Catalyst calls, no I/O.
const { bad } = require('./errors');

const TYPES = ['single', 'multiple', 'rating', 'text'];
const RATINGS = [1, 2, 3, 4, 5];
const MAX_QUESTIONS = 20;
const MAX_OPTIONS = 20;
const MAX_TEXT_ANSWER = 1000;
const MAX_JSON = 10000; // characters in one Text column

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function parseText(value, name, min, max, lines = false) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') throw bad(`${name} must be text`);
  const clean = value.toWellFormed().replace(/\r\n?/g, '\n')
    .replace(/\p{Cc}/gu, (c) => (lines && c === '\n' ? c : ' ')).trim();
  if (clean.length < min) throw bad(`${name} is required`);
  // Check here: do not rely on the column to refuse a text that is too long.
  if (clean.length > max) throw bad(`${name} can have at most ${max} characters`);
  return clean;
}

// Questions and options get their IDs from their place. That is safe because an
// answer is always read together with the version of the questions it was given to.
function parseContent(body) {
  const content = {
    title: parseText(body.title, 'title', 1, 150),
    intro: parseText(body.intro, 'intro', 0, 1000, true),
    questions: parseQuestions(body.questions),
  };
  if (JSON.stringify(content.questions).length > MAX_JSON) throw bad('The questions are too long together');
  return content;
}

function parseQuestions(list) {
  if (!Array.isArray(list) || !list.length || list.length > MAX_QUESTIONS) throw bad(`A survey needs 1 to ${MAX_QUESTIONS} questions`);
  return list.map((raw, i) => {
    const name = `Question ${i + 1}`;
    if (!isObject(raw) || !TYPES.includes(raw.type)) throw bad(`${name}: type must be one of ${TYPES.join(', ')}`);
    if (raw.required !== undefined && typeof raw.required !== 'boolean') throw bad(`${name}: required must be true or false`);
    const question = { id: `q${i + 1}`, type: raw.type, text: parseText(raw.text, `${name}: the text`, 1, 300), required: raw.required === true };
    if (raw.type === 'single' || raw.type === 'multiple') {
      if (!Array.isArray(raw.options) || raw.options.length < 2 || raw.options.length > MAX_OPTIONS) {
        throw bad(`${name}: needs 2 to ${MAX_OPTIONS} options`);
      }
      const texts = raw.options.map((option) => parseText(isObject(option) ? option.text : option, `${name}: every option`, 1, 200));
      if (new Set(texts).size !== texts.length) throw bad(`${name}: two options are the same`);
      question.options = texts.map((text, n) => ({ id: `o${n + 1}`, text }));
    }
    return question;
  });
}

// Checks answers against the questions that the person saw. Gives the same result
// for the same answers, whatever order they were sent in.
function parseAnswers(questions, raw) {
  if (!isObject(raw)) throw bad('answers must be an object');
  const known = new Set(questions.map((q) => q.id));
  if (Object.keys(raw).some((id) => !known.has(id))) throw bad('There is an answer to a question that does not exist');
  const answers = {};
  questions.forEach((question, i) => {
    const value = parseAnswer(question, raw[question.id], `Question ${i + 1}`);
    if (value !== undefined) answers[question.id] = value;
    else if (question.required) throw bad(`Question ${i + 1} needs an answer`);
  });
  if (!Object.keys(answers).length) throw bad('Please answer at least one question');
  if (JSON.stringify(answers).length > MAX_JSON) throw bad('Your answers are too long together. Please shorten the longest one.');
  return answers;
}

function parseAnswer(question, value, name) {
  if (value === undefined || value === null || value === '') return undefined;
  const ids = question.options?.map((option) => option.id);
  if (question.type === 'single') {
    if (!ids.includes(value)) throw bad(`${name}: choose one of the options`);
    return value;
  }
  if (question.type === 'multiple') {
    if (!Array.isArray(value) || value.some((id) => !ids.includes(id))) throw bad(`${name}: choose from the options`);
    const chosen = ids.filter((id) => value.includes(id));
    return chosen.length ? chosen : undefined;
  }
  if (question.type === 'rating') {
    if (!RATINGS.includes(value)) throw bad(`${name}: choose a number from 1 to 5`);
    return value;
  }
  return parseText(value, name, 0, MAX_TEXT_ANSWER, true) || undefined;
}

module.exports = { parseContent, parseAnswers, parseText, isObject, RATINGS };
