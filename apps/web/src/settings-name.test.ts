import { expect, it } from "@effect/vitest";
import { type Draft, Message, team, update } from "./settings-name.ts";

const target = team("be7283a7-c8d9-4934-b24e-069865c61a84");
const initial = { name: "Original", revision: 0 };
const send = (draft: Draft | null, message: Message) =>
  update(draft, message, target, initial);

const edit = (draft: Draft | null, value: string) =>
  send(draft, Message.Edited({ value })).draft;

const finish = (
  draft: Draft | null,
  outcome: Parameters<typeof Message.Finished>[0]["outcome"],
) =>
  send(draft, Message.Finished({ request: draft!.flight!.request, outcome }));

it("queues the newest edit behind a write and ignores a late completion for the older request", () => {
  const first = send(edit(null, "First"), Message.Flush()).draft;
  const queued = send(edit(first, "Latest"), Message.Flush());
  expect(queued.commands).toBeUndefined();
  expect(queued.draft?.flight).toEqual(first?.flight);

  const savedFirst = { name: "First", revision: 1 };
  const latest = finish(queued.draft, {
    _tag: "Saved",
    snapshot: savedFirst,
  }).draft;
  expect(latest).toMatchObject({
    value: "Latest",
    base: savedFirst,
    flight: { name: "Latest" },
  });
  const repeated = send(
    latest,
    Message.Finished({
      request: first!.flight!.request,
      outcome: { _tag: "Saved", snapshot: savedFirst },
    }),
  );
  expect(repeated.draft).toBe(latest);
});

it("checks a lost response before retrying and only writes if the newest draft still differs", () => {
  const first = send(edit(null, "First"), Message.Flush()).draft;
  const failed = finish(first, {
    _tag: "Failed",
    error: "Response lost",
  }).draft;
  const committed = { name: "First", revision: 1 };

  const retry = send(failed, Message.Retry()).draft;
  expect(retry?.flight).toMatchObject({ checking: true, name: "First" });
  const acknowledged = finish(retry, { _tag: "Checked", snapshot: committed });
  expect(acknowledged).toEqual({ draft: null, snapshot: committed });

  const changed = send(edit(failed, "Latest"), Message.Retry()).draft;
  expect(
    finish(changed, { _tag: "Checked", snapshot: committed }).draft,
  ).toMatchObject({
    value: "Latest",
    base: committed,
    flight: { checking: false, name: "Latest" },
  });
});

it("requires an explicit choice before applying an edit over a newer saved value", () => {
  const pending = send(edit(null, "Draft"), Message.Flush()).draft;
  const current = { name: "Saved elsewhere", revision: 1 };
  const conflict = finish(pending, {
    _tag: "Checked",
    snapshot: current,
  }).draft;

  expect(conflict).toMatchObject({
    base: current,
    value: "Draft",
    flight: null,
    recovery: { _tag: "Conflict" },
  });
  expect(send(conflict, Message.Flush()).commands).toBeUndefined();
  expect(send(conflict, Message.UseSavedValue()).draft).toBeNull();
  expect(send(conflict, Message.ApplyEdit()).draft).toMatchObject({
    base: current,
    flight: { name: "Draft" },
  });
});
