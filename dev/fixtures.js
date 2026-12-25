'use strict';
// The tables from the README.
const TABLES = {
  SurveyRevisions: {
    revision_key: { unique: true, max: 30 }, survey_id: { max: 16 }, revision_no: { int: true }, version_no: { int: true }, revision_token: { max: 36 },
    survey_state: { max: 10 }, invite_only: { max: 3 }, title_text: { max: 150 }, intro_text: { max: 1000 }, questions_json: { max: 10000 }, created_ms: { int: true },
  },
  SurveyInvitations: { token_hash: { unique: true, max: 64 }, survey_id: { max: 16 }, invite_label: { max: 100 }, created_ms: { int: true } },
  SurveyAnswers: { answer_key: { unique: true, max: 100 }, survey_id: { max: 16 }, version_no: { int: true }, submit_id: { max: 36 }, answers_json: { max: 10000 } },
};

module.exports = { TABLES };
