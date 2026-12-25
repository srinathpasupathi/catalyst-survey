# Prompt

Paste this into your coding agent, in an empty folder.

```text
Set up this survey app in my Catalyst by Zoho project:
https://github.com/srinathpasupathi/catalyst-survey

1. Clone the repo. Read AGENTS.md and README.md before you change anything.
2. Check that Node is version 22 or later, then run "npm run setup" and "npm test". Stop if a test fails.
3. Check that the Catalyst CLI is installed and that I am logged in. If not, tell me what to run. Do not ask me for passwords.
4. Show me my Catalyst projects and ask which one to use. Do not pick one yourself.
5. Walk me through README step 1 in the console: three tables with every column, Is Unique on revision_key, token_hash and answer_key, and no table permissions for App User. Create these for me only if you have a tool for it, and show me the list first.
6. Copy functions/survey_api/catalyst-config.example.json to catalyst-config.json. Ask me to run "npm run key" myself, to keep the editor key in my password manager and to give you only the hash.
7. Run "catalyst init" for the project I chose. Keep the catalyst.json from the repo.
8. Show me what you are about to deploy and wait for my yes. Then run "catalyst deploy --only functions:survey_api".
9. Give me the command from README step 4, so that I can run the race check with my editor key.
10. Tell me what README says about what is anonymous and what is not, before I send a survey to anyone.

Keep the unique columns, the versions of the questions, the privacy texts and the pinned @zcatalyst versions as they are.

Changes I want: (none)
```
