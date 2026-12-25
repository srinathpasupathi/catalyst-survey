# For coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

Survey app on Catalyst by Zoho. One Advanced I/O function that also serves both pages, three Data Store tables.

## Layout

- `functions/survey_api/lib/questions.js`: what a survey and an answer may look like, no I/O
- `functions/survey_api/lib/totals.js`, `csv.js`: totals and CSV from answers, no I/O
- `functions/survey_api/lib/surveys.js`: use cases. `submit()` saves answers, `addRevision()` is the only way to change a survey
- `functions/survey_api/lib/store.js`: the only file with Catalyst SDK calls
- `functions/survey_api/lib/app.js`: routes, editor key, body parsing, error answers
- `functions/survey_api/page/`: `editor.*` and `answer.*`, put into one HTML answer each by `lib/page.js`
- `dev/`: fake Catalyst API, local server, key maker, race check. Never deployed

## Commands

- `npm run setup`: install the function
- `npm test`: 28 tests
- `npm run dev`: local app with example surveys on `http://127.0.0.1:3000`
- `npm run key`: a new editor key and its hash
- `EDITOR_KEY=... npm run race -- URL`: makes and deletes a test survey on a deployment. Ask the user first
- `catalyst deploy --only functions:survey_api`: ask the user first

## Catalyst facts this code relies on

- Use `@zcatalyst/auth` 1.0.1 and `@zcatalyst/datastore` 1.0.0, exact versions, Node 22 or later, stack `node24`. On Node 20 an unpinned install silently gives 0.0.x.
- Do not add `zcatalyst-sdk-node` or Web SDK v4. They have been [deprecated since 1 October 2026](https://docs.catalyst.zoho.com/en/announcements/2026/js-sdk-launch/).
- Pass `scope` to every `zcAuth.init`, and the app to every service class: `new Datastore(app)`. Always pass the app to the service class, so calls run with the scope you chose.
- `executeZCQLQuery` is a method of `Datastore` and returns rows wrapped as `{ TableName: { ... } }`. Numbers come back as text.
- Failed calls reject with a plain object `{ statusCode, code, message }`, not an `Error`. Log these fields only. An SDK error can hold request headers, and the message of `UNPARSABLE_RESPONSE` holds the raw reply.
- The SDK repeats a request after a connection error, so an insert can report a duplicate of itself. Compare `submit_id` or `revision_token`.
- `INVALID_ID` can also mean that a table is missing. Do not turn it into a 404.
- A conditional UPDATE is not a lock. Use an insert into a unique column.
- ZCQL `=` ignores upper and lower case, unique columns do not. IDs and hashes are lower case only for that reason.
- `LIMIT offset,count` counts from 1 and gives at most 300 rows by default. A DELETE removes at most 300 by default. ROWID order is not insertion order.
- ZCQL has no bind parameters here. Only values that pass `literal()` or `int()` in `store.js` may go into a query.
- `API_KEY` is a reserved name for environment variables, and `result` is a reserved column name.

## Do not change

- `SurveyAnswers.answer_key` must stay unique, and with invitations it must be made from the invitation and nothing else.
- Read an answer only together with the questions of its own `version_no`. Option IDs mean nothing without it.
- Do not store totals.
- Rows in `SurveyRevisions` are added and never updated.
- Text from people goes into the pages with `textContent` and into CSV through `csvCell()`.
- The privacy texts in `page/answer.js` must match what is stored and logged. The access log of Catalyst has the time and the network address of every request, and Data Store saves the time of every row, so do not call any survey anonymous. If you store more, say so there.
- Do not claim live tests that nobody ran.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).
