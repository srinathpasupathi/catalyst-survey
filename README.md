# Surveys on Catalyst by Zoho

A small survey app on Catalyst by Zoho: write questions, share a public link or one-time invitations, see the totals and export the answers as CSV.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

- Four kinds of questions: one choice, several choices, a rating from 1 to 5, and short text.
- An invitation link gives one answer, also when the button is pressed twice or the reply gets lost.
- Every answer stays with the version of the questions that the person saw.
- Totals are worked out from the saved answers each time. There is no counter that could be wrong.

```
editor's browser                  visitor's browser
   |  x-editor-key                   |  public link, or link with an invitation
   v                                 v
survey_api (functions/)           Advanced I/O function, Node 24, serves both pages
   |
   v
SurveyRevisions                   every saved state of every survey
SurveyInvitations                 hashes of the invitation links
SurveyAnswers                     one row for each answer
```

Please read [What is anonymous, and what is not](#what-is-anonymous-and-what-is-not) before you ask real people.

## Status

- **Live, on 25 December 2026** in the Development environment of a Catalyst project in the India data centre: 20 submits at once for each invitation (40 invitations, one stored answer each), submits repeated after the connection was cut, closing a survey while answers came in, changing the questions while people answered, 700 answers with totals and CSV, 100 invitations in one call, a delete of 700 answers, wrong and missing keys, and hostile text. The answer page was also used live in a browser. [RESULTS.md](RESULTS.md) has the numbers.
- **Only locally:** 28 automated tests on Node.js 24, which run the real function and the real `@zcatalyst` packages against a small fake of the Catalyst API (`dev/fake-catalyst.js`). The editor page was used in a browser with the local app, at desktop and phone width, in light and dark.
- **Not tested:** the Production environment, other data centres, the limit of 5000 answers on real tables, opening the CSV in Excel or another spreadsheet, screen readers, and creating the tables by hand in the console (they were created through the API with the same settings).

## Quickest way

Give [PROMPT.md](PROMPT.md) to your coding agent.

## Try it without Catalyst

You need Node 22 or later.

```bash
npm run setup
npm test
npm run dev
```

`npm run dev` serves the app on `http://127.0.0.1:3000` with data in memory. It prints an editor key, a public survey and two invitation links.

## Set it up yourself

### 1. Tables

Create three tables in Data Store. Tick Is Unique when you create the column: it [cannot be changed later](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/).

`SurveyRevisions`

| Column | Type | Settings |
|---|---|---|
| `revision_key` | VarChar, 30 | **Is Unique**, mandatory. Survey ID and number, such as `4f0c9d2ab17e6358.3` |
| `survey_id` | VarChar, 16 | |
| `revision_no` | Int | 1, 2, 3 for each survey |
| `version_no` | Int | goes up when the title, introduction or questions change |
| `revision_token` | VarChar, 36 | |
| `survey_state` | VarChar, 10 | `draft`, `open`, `closed` or `deleting` |
| `invite_only` | VarChar, 3 | `yes` or `no` |
| `title_text` | VarChar, 150 | |
| `intro_text` | Text | |
| `questions_json` | Text | |
| `created_ms` | BigInt | |

`SurveyInvitations`

| Column | Type | Settings |
|---|---|---|
| `token_hash` | VarChar, 64 | **Is Unique**, mandatory |
| `survey_id` | VarChar, 16 | |
| `invite_label` | VarChar, 100 | who the link is for |
| `created_ms` | BigInt | |

`SurveyAnswers`

| Column | Type | Settings |
|---|---|---|
| `answer_key` | VarChar, 100 | **Is Unique**, mandatory |
| `survey_id` | VarChar, 16 | |
| `version_no` | Int | |
| `submit_id` | VarChar, 36 | |
| `answers_json` | Text | |

For all three, open [Scopes & Permissions](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/scopes-and-permissions/) and clear every permission for `App User`. A new table can have Select switched on for that role.

### 2. Editor key

```bash
npm run key
cp functions/survey_api/catalyst-config.example.json functions/survey_api/catalyst-config.json
```

Keep the key in a password manager. Put the hash into `catalyst-config.json` as `EDITOR_KEY_HASH`. The function never needs the key itself.

### 3. Deploy

The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

```bash
npm install -g zcatalyst-cli
catalyst login
npm run setup
catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
catalyst deploy --only functions:survey_api
```

`init` may reformat `catalyst.json`. The content must stay the same. The editor is at `https://YOUR_APP_DOMAIN/server/survey_api/`. A survey is at `https://YOUR_APP_DOMAIN/server/survey_api/s/SURVEY_ID`.

### 4. Check it

```bash
EDITOR_KEY=the-key-from-step-2 npm run race -- https://YOUR_APP_DOMAIN/server/survey_api
```

It makes a test survey with 10 invitations and sends 20 submits at once for each. Half of the rounds send different answers, the other half send the same submit 20 times. It prints `OK: one answer for each invitation` if that held, and deletes the test survey.

Catalyst can refuse a request with 429 before it reaches the function when many run at once. The check counts those apart. If too few requests got through, it prints `NOT PROVEN`: run it again.

## What is anonymous, and what is not

| | Public link | Invitation links |
|---|---|---|
| Can one person answer twice? | Yes, and the page says so | No, one answer for each link |
| Does the app ask who you are? | No | The link was made for one person |
| Can the answer be traced? | Not by name, but possibly by time and network address, see below | **Yes. It is not anonymous** |

- **With invitations, the answer is stored under the hash of the invitation, next to the name you typed for it.** The editor page and the CSV do not put the two together, but anyone who can read the tables can. That is the price for "exactly one answer": the invitation and the answer have to be the same row. The page tells people so before they answer.
- **With a public link, the app asks for no name and writes no network address into its tables. That does not make the answers anonymous.** Data Store saves the time of every row by itself. Catalyst keeps an access log of the function with the time and the network address of every request. Whoever can open both in the Catalyst console can often put an answer and an address together. In a small group, the time or the way someone writes can be enough as well. The page tells people so before they answer.
- Results and CSV list answers in a random order and without a time.
- The editor sees which invitations were used.
- Closing a survey keeps the answers. Deleting it removes the answers, the invitations and all versions of the questions.

Do not promise anonymity that this app does not give. Asking about health, religion or other private things needs more care than an example can offer, and often a legal check.

## API

The editor routes need the header `x-editor-key`.

```bash
URL=https://YOUR_APP_DOMAIN/server/survey_api

curl -H "x-editor-key: $EDITOR_KEY" -H 'Content-Type: application/json' $URL/api/surveys \
  -d "{\"key\":\"$(node -p 'crypto.randomUUID()')\",\"title\":\"Lunch\",\"inviteOnly\":false,\"questions\":[{\"type\":\"single\",\"text\":\"Pizza or soup?\",\"options\":[\"Pizza\",\"Soup\"],\"required\":true}]}"

curl -H "x-editor-key: $EDITOR_KEY" -H 'Content-Type: application/json' $URL/api/surveys/SURVEY_ID/state \
  -d '{"revision":1,"state":"open"}'

curl -H 'Content-Type: application/json' $URL/api/public/surveys/SURVEY_ID/answers \
  -d "{\"submitId\":\"$(node -p 'crypto.randomUUID()')\",\"version\":1,\"answers\":{\"q1\":\"o1\"}}"
```

| Editor route | Body or query | Result |
|---|---|---|
| `GET /api/surveys` | | all surveys |
| `POST /api/surveys` | `key` (a new UUID), `title`, `intro`, `inviteOnly`, `questions` | 201, a draft |
| `GET /api/surveys/ID` | | one survey with its `revision` |
| `POST /api/surveys/ID` | `revision`, `title`, `intro`, `questions` | 200, or 409 `changed_elsewhere` |
| `POST /api/surveys/ID/state` | `revision`, `state`: `open` or `closed` | 200 or 409 |
| `POST /api/surveys/ID/invitations` | `labels`: up to 100 names | 201 with the tokens, shown once |
| `GET /api/surveys/ID/invitations` | | names, and whether each was used |
| `GET /api/surveys/ID/results` | `version` | totals of one version |
| `GET /api/surveys/ID/csv` | `version` | CSV of one version |
| `POST /api/surveys/ID/delete` | `revision`, and the exact `title` | 200 |

| Public route | |
|---|---|
| `GET /api/public/surveys/ID` | the open questions and their `version` |
| `POST /api/public/surveys/ID/answers` | 201 saved, 200 the same submit was saved before, 409 `already_answered`, `closed` or `full` |

With invitations, send the token as the header `x-invitation`. In the link it stands behind a `#`, so a browser does not send it as part of the address.

An answer is an option ID for `single`, a list of option IDs for `multiple`, a number from 1 to 5 for `rating`, and a text of up to 1000 characters for `text`.

## How one answer stays one answer

"Look whether this invitation was used, then save" lets two submits through at once: both look first, and both save. So the check is the insert itself. `answer_key` is unique and is made from the survey and the hash of the invitation. Whoever inserts first has answered. The others get `DUPLICATE_VALUE`.

Then there is the reply that gets lost. The person sees an error, although the answer is saved, and presses the button again. Each filled-in form has an ID, `submit_id`, that the page keeps until the reply arrives. If the row that is already there has the same ID and the same answers, the person gets "saved" and not "you have already answered". This also covers the SDK, which repeats a request after a connection error.

Without invitations, `answer_key` is made from `submit_id`. So a repeated submit is still one answer, but opening the page again gives a second one.

A change to a survey works the same way. Each save is a new row with the next number in a unique column, based on the number the editor had loaded. If two tabs save at once, one of them is told to load the survey again.

What backs this up, and what does not: the docs say a unique column will [eliminate duplicate values](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/). They do not describe inserts at the same instant, so run the check in step 4. A conditional UPDATE is not a lock. Use an insert into a unique column.

## Things that can catch you out

- **Old SDK versions on Node 20.** `@zcatalyst/*` 1.x needs Node 22 or later. On Node 20, `npm install @zcatalyst/auth` without a version quietly installs 0.0.4. The versions here are pinned; keep them pinned.
- **A forgotten Is Unique.** The function checks the three columns before its first write and refuses to save anything if one is not unique. The reason is in the function log.
- **Changing an open survey starts a new version.** Someone who still has the old page open can send it, and the answer counts for the old version. Totals of two versions are never added up, because "option 2" may mean something else.
- **Closing is not a sharp line.** An answer that is on its way in the moment you close the survey can still be saved.
- **CSV and formulas.** A spreadsheet runs a cell that starts with `=`, `+`, `-` or `@` as a formula. Such text gets an apostrophe in front. The same happens after a semicolon, a tab or a line break inside a text, also when quotes stand in between, because a spreadsheet that is set to semicolons would split there. If you process the file with a program, expect that apostrophe.
- **A public link has no protection against floods.** Anyone who has it can send answers with a script. A survey stops at about 5000 answers. Close it if something looks wrong, and use invitations when the numbers matter.
- **Invitation links are shown once.** Only their hash is stored. If one gets lost, make a new one. The old one keeps working until it is used.
- **There is one editor key** for everyone who edits, and it opens all surveys. For several editors with different rights, add [Catalyst Authentication](https://docs.catalyst.zoho.com/en/cloud-scale/help/authentication/native-catalyst-authentication/hosted-authentication-type/introduction/).
- **By default, ZCQL returns at most 300 rows, and a DELETE removes at most 300.** The function reads page by page and repeats the DELETE until nothing is left.
- **`new Datastore(app)`, always with the app.** Always pass the app to the service class, so calls run with the scope you chose. A test checks it.
- **A deploy replaces the environment variables** with the ones in `catalyst-config.json`. Change them there, not only in the console.
- **Cookies.** This app sets none. Catalyst adds technical cookies of its own to the answers of a function, so do not write "no cookies" into your privacy notice.

## When not to use this

If you need logic between questions, files, several languages, reminders by email or serious protection against cheating, use a finished product such as [Zoho Survey](https://www.zoho.com/survey/). For elections or anything that must be secret and countable at the same time, use neither. Use this when you want a small survey you can change, or a pattern for "exactly one answer for each invitation".

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-appointment-booking](https://github.com/srinathpasupathi/catalyst-appointment-booking): take bookings without double booking
- [catalyst-expense-approvals](https://github.com/srinathpasupathi/catalyst-expense-approvals): submit, approve and reject expenses with an audit trail
- [catalyst-feedback-board](https://github.com/srinathpasupathi/catalyst-feedback-board): collect ideas and votes from visitors
- [catalyst-helpdesk](https://github.com/srinathpasupathi/catalyst-helpdesk): tickets, replies and internal notes

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

MIT
