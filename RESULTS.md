# Test results

Measured on 25 December 2026 in the Development environment. These are observations from one morning, not guarantees.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

## Setup

| | |
|---|---|
| Data centre | India |
| Function | Advanced I/O, stack `node24` |
| Packages | `@zcatalyst/auth` 1.0.1, `@zcatalyst/datastore` 1.0.0 |
| Tables | The three from the README, no permissions for App User |
| Data | Made up |

The project was shared with other tests at the same time, so the times and the number of 429 answers are only a hint.

## One answer for each invitation

```bash
EDITOR_KEY=... npm run race -- https://YOUR_APP_DOMAIN/server/survey_api
```

Four runs with 10 invitations each, 20 submits at once for each invitation. The last run, with the final code:

```text
Invitation 1, different submits 20 times at once: 1 saved, 0 recognised, 14 refused, 5 stopped by a limit (429 or 503), 0 other. 1 answers in the results, 1 expected
Invitation 2, the same submit 20 times at once: 1 saved, 16 recognised, 0 refused, 3 stopped by a limit (429 or 503), 0 other. 2 answers in the results, 2 expected
Invitation 3, different submits 20 times at once: 1 saved, 0 recognised, 15 refused, 4 stopped by a limit (429 or 503), 0 other. 3 answers in the results, 3 expected
Invitation 4, the same submit 20 times at once: 1 saved, 14 recognised, 0 refused, 5 stopped by a limit (429 or 503), 0 other. 4 answers in the results, 4 expected
Invitation 5, different submits 20 times at once: 1 saved, 0 recognised, 14 refused, 5 stopped by a limit (429 or 503), 0 other. 5 answers in the results, 5 expected
Invitation 6, the same submit 20 times at once: 1 saved, 14 recognised, 0 refused, 5 stopped by a limit (429 or 503), 0 other. 6 answers in the results, 6 expected
Invitation 7, different submits 20 times at once: 1 saved, 0 recognised, 14 refused, 5 stopped by a limit (429 or 503), 0 other. 7 answers in the results, 7 expected
Invitation 8, the same submit 20 times at once: 1 saved, 14 recognised, 0 refused, 5 stopped by a limit (429 or 503), 0 other. 8 answers in the results, 8 expected
Invitation 9, different submits 20 times at once: 1 saved, 0 recognised, 17 refused, 2 stopped by a limit (429 or 503), 0 other. 9 answers in the results, 9 expected
Invitation 10, the same submit 20 times at once: 1 saved, 14 recognised, 0 refused, 5 stopped by a limit (429 or 503), 0 other. 10 answers in the results, 10 expected
OK: one answer for each invitation
```

All four runs ended with `OK`. In each round 2 to 5 of the 20 requests were stopped by a limit.

To see whether the submits really met at the insert, a temporary copy of the function reported which refusals came from the unique column. With 8 invitations and 20 different submits each, 6 rounds had 14 to 16 submits that reached the insert and got `DUPLICATE_VALUE`, one had 2, and in one round the winner was already visible to all others. 8 answers were stored for the 8 invitations.

## Other checks

| Check | Result |
|---|---|
| Connection cut 42 to 174 ms after sending, then the same submit again, 12 invitations (10 cut before the reply, 2 after it) | 200 "saved" for each repeat, 12 answers stored |
| The same submit ID with different answers | 409 `already_answered`, the first answer is unchanged |
| `x-invitation` and `x-editor-key` | Both reach the function |
| Missing, wrong, or upper-case invitation | 403, no questions in the reply |
| All 10 editor routes without a key, with a wrong key, and with only an invitation | 401, no data in the reply |
| Public pages and replies | No names, invitations or answers of others in them |
| 100 invitations in one call | 100 stored, about 0.3 s. 101 are refused with 400 |
| Invitations for a survey with a public link | 409 `not_invite_only` |
| Closing while 6 clients kept sending, 4 times | Stored answers equal to the 201 replies each time. Nothing that was sent after the "closed" reply was saved. 1 to 4 answers that were already on their way got their 201 after it |
| Options turned round while 6 clients kept answering | Every answer counted for the version that the client had loaded |
| 8 saves at once from the same revision, 5 times | One 200 and seven 409 each time, and the saved title was the one of the 200 |
| 700 answers, sent 8 at a time | 700 stored. All totals equal to what was sent. Spot checks with `COUNT` and `LIKE` on the table gave the same numbers |
| Results and CSV with 700 answers | 0.13 to 0.16 s each. 700 CSV rows, and each of the 234 different texts in them exactly once |
| Deleting that survey | 0.5 s, 0 answers left, another survey untouched |
| Bad bodies | 415 for a wrong content type, 400 for broken JSON, 413 above 128 KB |

## Hostile text

Answers with HTML, quotes, ZCQL fragments, emoji and a right-to-left mark came back unchanged from the API, apart from control characters and spaces at the ends, which are removed on purpose. In the pages they show up as plain text. In the CSV, cells with `=1+1`, `+1`, `-1` and `@SUM(A1)` start with an apostrophe. Headers and three of the rows, with a made-up survey ID in the file name:

```text
content-type: text/csv;charset=utf-8
content-disposition: attachment; filename="survey-0123456789abcdef-version-1.csv"
cache-control: no-store

"3","'=1+1","'+1"
"5","'=1+1","'-1"
"13","'=1+1","'@SUM(A1)"
```

## What is really stored and logged

- A row in `SurveyAnswers` has the answer key, the survey, the version, the submit ID and the answers. Data Store adds `CREATEDTIME`.
- With invitations, the answer key contains the hash that stands next to the name in `SurveyInvitations`.
- The access log of the function has the time, the path and the network address of the caller for every request. So an answer through a public link can often be matched to an address. The README and the answer page say so.
- No invitation and no answer was found in the logs that were looked at: the newest 100 lines of the access log and of the application log.

## Changed because of these tests

- The answer page said only that the hosting "may keep technical logs". It now names the time and the network address.
- CSV: text such as `a";"=1+1;b` could still start a formula in a spreadsheet that is set to semicolons. Quotes after a separator are now skipped as well.
- After a saved answer, loading the page again in the same tab and answering again said "already saved". It is now a new answer, as the page promises for public links.
- When the SDK cannot read a reply, its error message holds the whole reply. That message is no longer written to the log.
