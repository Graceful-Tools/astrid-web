Run the weekly deep review over both Astrid repos.

The review itself is `../../scripts/weekly-deep-review.prompt.md` — **read that file from
disk and execute it.** Do not improvise a review from this description; the prompt changes
and this file does not. The protocol it follows (lock, dedupe, summary, `RESULT:` line) is in
`docs/RECURRING_REVIEWS.md`.

Normally it runs from its trigger task, `[mac] [recurring] Deep review — both repos` on Astrid Web
To-do. Running it by hand means you are testing it, or standing in because the trigger didn't
run. Say which in your summary. If the trigger task is missing, recreate it from the table in
`docs/RECURRING_REVIEWS.md`.

This repo's `.mcp.json` provides the `astrid` MCP server, so file with MCP `create_task`
(check that `lists` is not empty), or with the OAuth scripts:

```bash
npx tsx scripts/create-task.ts   "[deep-review] <title>" "<description>" -p <1|2|3>
npx tsx scripts/file-ios-task.ts "[deep-review][ios] <title>" "<description>" -p 2
```

Operational detail — the trigger, and how to verify a change without touching the real
boards — is in `docs/WEEKLY_DEEP_REVIEW.md`.
