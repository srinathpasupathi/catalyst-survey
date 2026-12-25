'use strict';

// An error whose message is safe to show to the caller.
class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const bad = (message) => new AppError(400, 'invalid_input', message);

module.exports = { AppError, bad };
