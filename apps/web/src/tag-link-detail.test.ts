import { it } from "@effect/vitest";
import { vi } from "vitest";
import type { HtmlBuilder } from "foldkit/html";
import { Scene } from "foldkit/test";
import { FocusDetail } from "./item-detail.ts";
import type { IndexedItem, ItemIndex } from "./item-sync-contract.ts";
import { linksPage } from "./items-contract.ts";
import type * as Links from "./links.ts";
import { searchLimit, searchPath } from "./search-contract.ts";
import { tagLinkDetail, tagLinkDetailPane } from "./tag-link-detail.ts";

// Render the shared Foldkit controls in Vitest without compiling StyleX.
vi.mock(
  import.meta.resolve("@stylexjs/stylex", import.meta.resolve("@orumai/ui")),
  () => ({
    create: (styles: unknown) => styles,
    defineVars: (tokens: unknown) => tokens,
    createTheme: () => ({}),
    defineMarker: () => ({}),
    defaultMarker: () => ({}),
    keyframes: () => "pulse",
    props: () => ({ className: "test" }),
    when: { ancestor: (selector: string) => selector },
  }),
);

const id = crypto.randomUUID();
const tag: IndexedItem = {
  id,
  kind: "tag",
  title: "Launch",
  updatedAt: 0,
  tagIds: [],
};
const link: IndexedItem = {
  ...tag,
  kind: "link",
  title: "https://example.org/a?b=c",
  savedAt: 12345,
  updatedAt: 45678,
};
const snapshot = (...items: IndexedItem[]): ItemIndex => ({
  version: 1,
  items,
  relations: [],
});
type Model = { kind: "tag" | "link"; index: ItemIndex | null; failed: boolean };
type Message =
  | Links.Message
  | { _tag: "FocusUpdated" }
  | { _tag: "Synced"; index: ItemIndex };
const detail = {
  update: (model: Model, message: Message) => ({
    model:
      message._tag === "Synced" ? { ...model, index: message.index } : model,
    outMessage: message._tag === "RequestedCopyUrl" ? message.url : undefined,
  }),
  view: (model: Model, h: HtmlBuilder<Message>) =>
    tagLinkDetail(
      {
        ...model,
        id,
        related: (source) => h.section([h.AriaLabel("Related")], [source]),
        screenSwitcher: () => h.empty,
        toLinksMessage: (message) => message,
      },
      h,
    ),
};
const focused = Scene.Mount.resolve(FocusDetail, { _tag: "FocusUpdated" });
const open = Scene.role("link", { name: "Open link" });
const related = Scene.label("Related");

it("lists all tagged items, independently of Related, and updates with the index", () => {
  const rows: IndexedItem[] = Array.from(
    { length: searchLimit + 1 },
    (_, i) => ({
      ...tag,
      id: crypto.randomUUID(),
      title: `Task ${i}`,
      kind: "task",
      tagIds: [id],
    }),
  );
  const file: IndexedItem = {
    ...rows[0]!,
    kind: "file",
    id: crypto.randomUUID(),
    title: "Notes",
  };
  Scene.scene(
    detail,
    Scene.given({
      kind: "tag",
      index: snapshot(tag, ...rows, file, {
        ...file,
        id: crypto.randomUUID(),
        tagIds: [],
      }),
      failed: false,
    }),
    focused,
    Scene.expect(Scene.label("Back to Search")).toHaveAttr("href", searchPath),
    Scene.expect(Scene.label("Tagged items")).toContainText("Notes"),
    Scene.expect(Scene.role("link", { name: "Notes" })).toHaveAttr(
      "aria-description",
      "File",
    ),
    Scene.expectAll(Scene.all.selector('[data-slot="item-media"]')).toHaveCount(
      rows.length + 1,
    ),
    Scene.expect(Scene.selector('[data-slot="item-description"]')).toBeAbsent(),
    Scene.expectAll(Scene.all.selector('[data-slot="item"]')).toHaveCount(
      rows.length + 1,
    ),
    Scene.expect(related).toHaveText(id),
    Scene.Subscription.emit({
      _tag: "Synced",
      index: snapshot({ ...tag, title: "Released" }),
    }),
    Scene.expect(Scene.text("Released")).toExist(),
    Scene.expect(Scene.text("No items have this tag.")).toExist(),
    Scene.expect(related).toHaveText(id),
    Scene.Subscription.emit({ _tag: "Synced", index: snapshot() }),
    Scene.expect(Scene.text("This tag is unavailable.")).toExist(),
    Scene.expect(related).toBeAbsent(),
  );
});

it("opens saved URLs explicitly and copies the exact value from the item index", () => {
  Scene.scene(
    detail,
    Scene.given({ kind: "link", index: snapshot(link), failed: false }),
    focused,
    Scene.expect(Scene.label("Back to Links")).toHaveAttr("href", linksPage),
    Scene.expect(Scene.text(link.title)).toExist(),
    Scene.expect(Scene.selector("time")).toHaveAttr(
      "dateTime",
      new Date(link.savedAt!).toISOString(),
    ),
    Scene.expect(open).toHaveAttr("href", link.title),
    Scene.expect(open).toHaveAttr("target", "_blank"),
    Scene.expect(open).toHaveAttr("rel", "noopener noreferrer"),
    Scene.expect(related).toHaveText(id),
    Scene.click(Scene.role("button", { name: "Copy URL" })),
    Scene.expectOutMessage(link.title),
  );
});

it("does not expose actions for unsafe URLs or a mismatched kind", () => {
  for (const item of [
    tag,
    { ...link, title: "javascript:alert(1)" },
    { ...link, title: "https://a:b@example.org" },
  ])
    Scene.scene(
      detail,
      Scene.given({ kind: "link", index: snapshot(item), failed: false }),
      focused,
      Scene.expect(open).toBeAbsent(),
      Scene.expect(related).toBeAbsent(),
      Scene.expect(Scene.text("This link is unavailable.")).toExist(),
    );
});

it("distinguishes loading from sync failure and keeps confirmed details visible", () => {
  for (const failed of [false, true])
    Scene.scene(
      detail,
      Scene.given({ kind: "tag", index: null, failed }),
      focused,
      Scene.expect(
        Scene.within(Scene.label("Tag details"), Scene.role("status")),
      ).toHaveText(failed ? "Could not load this tag." : "Loading tag…"),
      Scene.expect(related).toBeAbsent(),
    );
  Scene.scene(
    detail,
    Scene.given({ kind: "link", index: snapshot(link), failed: true }),
    focused,
    Scene.expect(Scene.text("Could not refresh this link.")).toExist(),
    Scene.expect(open).toHaveAttr("href", link.title),
    Scene.expect(related).toHaveText(id),
  );
});

const pane = {
  update: detail.update,
  view: (model: Model, h: HtmlBuilder<Message>) =>
    tagLinkDetailPane(
      {
        ...model,
        id,
        related: (source) => h.section([h.AriaLabel("Related")], [source]),
        navigation: () => [h.a([h.Href(searchPath)], ["Back to results"])],
        href: (itemId) => `${searchPath}#${itemId}`,
        toLinksMessage: (message) => message,
      },
      h,
    ),
};

it("renders the same tag and link controls inside a collection's detail pane", () => {
  const task = {
    ...tag,
    id: crypto.randomUUID(),
    title: "Prepare",
    kind: "task" as const,
    tagIds: [id],
  };
  Scene.scene(
    pane,
    Scene.given({ kind: "tag", index: snapshot(tag, task), failed: false }),
    focused,
    Scene.expect(Scene.role("link", { name: "Back to results" })).toHaveAttr(
      "href",
      searchPath,
    ),
    Scene.expect(Scene.role("link", { name: "Manage tags" })).toExist(),
    Scene.expect(
      Scene.selector(`a[href="${searchPath}#${task.id}"]`),
    ).toContainText(task.title),
    Scene.expect(related).toHaveText(id),
  );
  Scene.scene(
    pane,
    Scene.given({ kind: "link", index: snapshot(link), failed: false }),
    focused,
    Scene.expect(open).toHaveAttr("href", link.title),
    Scene.expect(related).toHaveText(id),
    Scene.click(Scene.role("button", { name: "Copy URL" })),
    Scene.expectOutMessage(link.title),
  );
});
