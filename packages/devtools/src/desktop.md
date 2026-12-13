# Desktop testing

Use this tool locally for native app controls. For web page content use
`oru browser guide`. Replace `oru` with `bun --no-env-file run oru-dev` at
the project root when the global CLI is unavailable.

1. Confirm the intended test app, fixture and expected result. The operating
   system desktop is shared. Per-checkout sessions separate element references,
   but do not isolate apps, user data or input. Avoid parallel desktop tests.
   Runner tasks have no isolated desktop and cannot use this command.
2. Read `oru desktop skills get desktop` and `oru desktop skills get platform`
   for the installed version. Check `oru desktop permissions` when setup is
   unclear. Ask the operator to handle any required OS permissions.
3. Scope the snapshot to the test app with
   `oru desktop snapshot --app "$TEST_APP" -i`. Narrow to a single test window
   with `--window-id` if needed. Prefer semantic actions. Use the exact
   qualified ref from the current snapshot in `oru desktop click "$REF"`.
4. Re-snapshot the same window and check the expected change. Refresh stale
   refs before retrying. Stop if an unexpected permission prompt, unsaved work
   or another user's window appears.
5. Report the action, observed result and any limitations. Keep snapshots,
   screenshots, traces and clipboard contents private. Close only fixtures you
   created and leave unrelated applications untouched.
