'use strict';
const { createHandler } = require('./lib/app');
const { getStore } = require('./lib/store');

module.exports = createHandler({ getStore, editorKeyHash: process.env.EDITOR_KEY_HASH });
