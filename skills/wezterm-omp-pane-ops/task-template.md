# The template of a task

Use this template for the `task` text of every spawn. The spawn refuses a task
without the sections Target and Acceptance when `commsStandard.mode` is `enforce`.
The spawn adds a warning to the reply when the mode is `warn`.

A worker that has no scope and no stop criterion wanders and runs long. The two
required sections give the worker both.

## Template

```text
# Target
Edit only <file> and <test file>.
Do not touch any other file.

# Change
1. <One step. One instruction per sentence.>
2. <The next step.>

# Acceptance
Run <one command>. The command must exit with code 0.
Do not run <the slow check that the worker must skip>.
```

## Rules

- Write a heading for each section. A word inside a sentence does not count.
- Name the files that the worker can change in Target. Name the files that it must not touch.
- Put one command and its expected output in Acceptance.
- Omit the section Change for a read-only task. State in Acceptance what the worker reports.
- Do not set `timeoutMs` on the spawn call. The configured value applies.
- Write the text in English, with 20 words or fewer in each sentence.
- Do not copy a context block that two workers share. Write one fact and pass `facts`. See `SKILL.md`.
- Put each command, path, branch and identifier in backticks, for example `npm test -- --watch=false`. Do not change its text.

## Browser tasks with a login

Add these rules when a task uses a browser with a login:

- Name the site, the profile or the tab, and the pages that the worker can open.
- Name each action that the worker can take. Without that list, the worker only reads.
- The worker must not enter, read or report a password, a cookie, a token or a one-time code.
- When a page asks for a login, a captcha or a payment, the worker stops and reports `needs_input`.
- The worker must not send, publish, buy, delete or change a setting unless the task names that action.
- The worker does not close or navigate a tab that it did not open.
- The report names each page address and what the worker saw. It holds no private data that the task did not ask for.
