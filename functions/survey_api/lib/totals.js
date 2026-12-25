'use strict';
// Totals and CSV rows for one version of the questions. No I/O.
// Totals are always worked out from the saved answers. No counter is stored.
const { RATINGS } = require('./questions');
const { csvRow } = require('./csv');

const SHOWN_TEXTS = 200;

function createTotals(questions) {
  let count = 0;
  const parts = questions.map((question) => ({
    ...question, answered: 0,
    ...(question.options && { options: question.options.map((option) => ({ ...option, count: 0 })) }),
    ...(question.type === 'rating' && { ratings: RATINGS.map((rating) => ({ rating, count: 0 })) }),
    ...(question.type === 'text' && { texts: [] }),
  }));
  return {
    add(answers) {
      count++;
      for (const part of parts) {
        const value = answers[part.id];
        if (value === undefined) continue;
        part.answered++;
        if (part.options) {
          for (const option of part.options) if ([value].flat().includes(option.id)) option.count++;
        } else if (part.ratings) {
          part.ratings[value - 1].count++;
        } else if (part.texts.length < SHOWN_TEXTS) {
          part.texts.push(value);
        }
      }
    },
    get: () => ({
      answers: count,
      questions: parts.map((part) => {
        if (!part.ratings || !part.answered) return part;
        const sum = part.ratings.reduce((total, r) => total + r.rating * r.count, 0);
        return { ...part, average: Math.round((sum / part.answered) * 100) / 100 };
      }),
    }),
  };
}

// A question with several choices gets one column for each option, with 1 or 0.
// The cells stay empty when the person skipped the question.
function csvHeader(questions) {
  return csvRow(['Answer', ...questions.flatMap((q) => (q.type === 'multiple' ? q.options.map((o) => `${q.text} [${o.text}]`) : [q.text]))]);
}
function csvAnswer(questions, number, answers) {
  return csvRow([number, ...questions.flatMap((q) => {
    const value = answers[q.id];
    if (q.type === 'multiple') return q.options.map((o) => (value === undefined ? '' : Number(value.includes(o.id))));
    if (value === undefined) return [''];
    return [q.type === 'single' ? q.options.find((o) => o.id === value).text : value];
  })]);
}

module.exports = { createTotals, csvHeader, csvAnswer };
