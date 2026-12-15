import { expect, it } from "@effect/vitest";
import { type Draft, Message, update, workspace } from "./settings-name.ts";

const target = workspace("be7283a7-c8d9-4934-b24e-069865c61a84");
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

it("only starts saving a valid changed edit on blur", () => {
  const edited = send(null, Message.Edited({ value: " Changed " }));
  expect(edited.commands).toBeUndefined();
  expect(send(edited.draft, Message.Resumed())).toEqual({
    draft: edited.draft,
  });
  expect(send(edited.draft, Message.Blurred()).draft?.flight?.name).toBe(
    "Changed",
  );

  expect(send(edit(null, " Original "), Message.Blurred())).toEqual({
    draft: null,
  });
  const invalid = edit(null, " ");
  expect(send(invalid, Message.Blurred())).toEqual({ draft: invalid });
});

it("queues the latest blurred value and preserves later typing until its own blur", () => {
  const first = send(edit(null, "First"), Message.Blurred()).draft;
  const second = send(edit(first, "Second"), Message.Blurred()).draft;
  const queued = send(edit(second, "Latest"), Message.Blurred());
  expect(queued.commands).toBeUndefined();
  expect(queued.draft?.flight).toEqual(first?.flight);

  const savedFirst = { name: "First", revision: 1 };
  const latest = finish(edit(queued.draft, "Still typing"), {
    _tag: "Saved",
    snapshot: savedFirst,
  }).draft;
  expect(latest).toMatchObject({
    value: "Still typing",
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

  const settled = finish(latest, {
    _tag: "Saved",
    snapshot: { name: "Latest", revision: 2 },
  });
  expect(settled.commands).toBeUndefined();
  expect(settled.draft).toMatchObject({ value: "Still typing", flight: null });
  expect(send(settled.draft, Message.Blurred()).draft?.flight?.name).toBe(
    "Still typing",
  );
});

it("starts a name save after another profile write only if the edit was blurred", () => {
  const editing = edit(null, "First");
  const delayed = update(editing, Message.Blurred(), target, initial, true);
  expect(delayed.commands).toBeUndefined();
  expect(
    send(edit(delayed.draft, "Still typing"), Message.Resumed()).draft,
  ).toMatchObject({ value: "Still typing", flight: { name: "First" } });
});

it("checks a lost response before retrying and only writes if the newest draft still differs", () => {
  const first = send(edit(null, "First"), Message.Blurred()).draft;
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
    finish(edit(changed, "Still typing"), {
      _tag: "Checked",
      snapshot: committed,
    }).draft,
  ).toMatchObject({
    value: "Still typing",
    base: committed,
    flight: { checking: false, name: "Latest" },
  });
});

it("requires an explicit choice before applying an edit over a newer saved value", () => {
  const pending = send(edit(null, "Draft"), Message.Blurred()).draft;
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
  expect(send(conflict, Message.Blurred()).commands).toBeUndefined();
  expect(send(conflict, Message.UseSavedValue()).draft).toBeNull();
  expect(send(conflict, Message.ApplyEdit()).draft).toMatchObject({
    base: current,
    flight: { name: "Draft" },
  });
});
