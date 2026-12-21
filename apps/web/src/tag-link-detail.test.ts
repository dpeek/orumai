import { FocusDetail } from "./item-detail.ts";
import { Locator } from "effect/ui/testing";
import { HtmlLocator } from "effect/ui/html/testing";
import { Effect } from "effect";
import { expect, it } from "@effect/vitest";
import { vi } from "vitest";
import type { Html } from "effect/ui/html";
import { routeScene } from "./route-view-test-support.ts";
import type { IndexedItem, ItemIndex } from "./item-sync-contract.ts";
import { linksPage } from "./items-contract.ts";
import type * as Links from "./links.ts";
import { searchLimit, searchPath } from "./search-contract.ts";
import { tagLinkDetail, tagLinkDetailPane } from "./tag-link-detail.ts";

// Render the shared Effect UI controls in Vitest without compiling StyleX.
vi.mock("@orumai/ui", async (original) => {
  const { testDetailToolbar } = await import("./route-view-test-support.ts");
  return testDetailToolbar(await original<typeof import("@orumai/ui")>());
});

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
  view: (model: Model, h: Html.H<Message>) =>
    tagLinkDetail(
      {
        ...model,
        id,
        related: (source) =>
          h.section.attr("aria-label", "Related").children([source]),
        screenSwitcher: () => null,
        toLinksMessage: (message) => message,
      },
      h,
    ),
};
const open = HtmlLocator.role("link", { name: "Open link" });
const related = HtmlLocator.label("Related");

it.effect(
  "lists all tagged items, independently of Related, and updates with the index",
  () =>
    Effect.gen(function* () {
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
      {
        const scene = yield* routeScene(detail, {
          kind: "tag",
          index: snapshot(tag, ...rows, file, {
            ...file,
            id: crypto.randomUUID(),
            tagIds: [],
          }),
          failed: false,
        });
        scene.mounted(FocusDetail, { _tag: "FocusUpdated" });
        scene
          .expect(HtmlLocator.label("Back to Search"))
          .toHaveAttribute("href", searchPath);
        scene
          .expect(HtmlLocator.label("Tagged items"))
          .toHaveText(new RegExp("Notes"));
        scene
          .expect(HtmlLocator.role("link", { name: "Notes" }))
          .toHaveAttribute("aria-description", "File");
        expect(scene.all(Locator.attr("data-slot", "item-media"))).toHaveLength(
          rows.length + 1,
        );
        scene
          .expect(Locator.attr("data-slot", "item-description"))
          .toBeAbsent();
        expect(scene.all(Locator.attr("data-slot", "item"))).toHaveLength(
          rows.length + 1,
        );
        scene.expect(related).toHaveText(id);
        scene.given(
          (model) =>
            detail.update(model, {
              _tag: "Synced",
              index: snapshot({ ...tag, title: "Released" }),
            }).model,
        );
        scene.mounted(FocusDetail, { _tag: "FocusUpdated" });
        scene.expect(Locator.text("Released")).toExist();
        scene.expect(Locator.text("No items have this tag.")).toExist();
        scene.expect(related).toHaveText(id);
        scene.given(
          (model) =>
            detail.update(model, { _tag: "Synced", index: snapshot() }).model,
        );
        scene.mounted(FocusDetail, { _tag: "FocusUpdated" });
        scene.expect(Locator.text("This tag is unavailable.")).toExist();
        scene.expect(related).toBeAbsent();
      }
    }),
);

it.effect(
  "opens saved URLs explicitly and copies the exact value from the item index",
  () =>
    Effect.gen(function* () {
      {
        const scene = yield* routeScene(detail, {
          kind: "link",
          index: snapshot(link),
          failed: false,
        });
        scene.mounted(FocusDetail, { _tag: "FocusUpdated" });
        scene
          .expect(HtmlLocator.label("Back to Links"))
          .toHaveAttribute("href", linksPage);
        scene.expect(Locator.text(link.title)).toExist();
        scene
          .expect(Locator.tag("time"))
          .toHaveAttribute("datetime", new Date(link.savedAt!).toISOString());
        scene.expect(open).toHaveAttribute("href", link.title);
        scene.expect(open).toHaveAttribute("target", "_blank");
        scene.expect(open).toHaveAttribute("rel", "noopener noreferrer");
        scene.expect(related).toHaveText(id);
        scene.click(HtmlLocator.role("button", { name: "Copy URL" }));
        scene.emitted(link.title);
      }
    }),
);

it.effect("does not expose actions for unsafe URLs or a mismatched kind", () =>
  Effect.gen(function* () {
    for (const item of [
      tag,
      { ...link, title: "javascript:alert(1)" },
      { ...link, title: "https://a:b@example.org" },
    ]) {
      const scene = yield* routeScene(detail, {
        kind: "link",
        index: snapshot(item),
        failed: false,
      });
      scene.mounted(FocusDetail, { _tag: "FocusUpdated" });
      scene.expect(open).toBeAbsent();
      scene.expect(related).toBeAbsent();
      scene.expect(Locator.text("This link is unavailable.")).toExist();
    }
  }),
);

it.effect(
  "distinguishes loading from sync failure and keeps confirmed details visible",
  () =>
    Effect.gen(function* () {
      for (const failed of [false, true]) {
        const scene = yield* routeScene(detail, {
          kind: "tag",
          index: null,
          failed,
        });
        scene.mounted(FocusDetail, { _tag: "FocusUpdated" });
        scene
          .expect(
            Locator.inside(
              HtmlLocator.label("Tag details"),
              HtmlLocator.role("status"),
            ),
          )
          .toHaveText(failed ? "Could not load this tag." : "Loading tag…");
        scene.expect(related).toBeAbsent();
      }
      {
        const scene = yield* routeScene(detail, {
          kind: "link",
          index: snapshot(link),
          failed: true,
        });
        scene.mounted(FocusDetail, { _tag: "FocusUpdated" });
        scene.expect(Locator.text("Could not refresh this link.")).toExist();
        scene.expect(open).toHaveAttribute("href", link.title);
        scene.expect(related).toHaveText(id);
      }
    }),
);

const pane = {
  update: detail.update,
  view: (model: Model, h: Html.H<Message>) =>
    tagLinkDetailPane(
      {
        ...model,
        id,
        related: (source) =>
          h.section.attr("aria-label", "Related").children([source]),
        navigation: () =>
          h.a.attr("href", searchPath).children("Back to results"),
        href: (itemId) => `${searchPath}#${itemId}`,
        toLinksMessage: (message) => message,
      },
      h,
    ),
};

it.effect(
  "renders the same tag and link controls inside a collection's detail pane",
  () =>
    Effect.gen(function* () {
      const task = {
        ...tag,
        id: crypto.randomUUID(),
        title: "Prepare",
        kind: "task" as const,
        tagIds: [id],
      };
      {
        const scene = yield* routeScene(pane, {
          kind: "tag",
          index: snapshot(tag, task),
          failed: false,
        });
        scene.mounted(FocusDetail, { _tag: "FocusUpdated" });
        scene
          .expect(HtmlLocator.role("link", { name: "Back to results" }))
          .toHaveAttribute("href", searchPath);
        scene
          .expect(HtmlLocator.role("link", { name: "Manage tags" }))
          .toExist();
        scene
          .expect(Locator.attr("href", `${searchPath}#${task.id}`))
          .toHaveText(new RegExp(task.title));
        scene.expect(related).toHaveText(id);
      }
      {
        const scene = yield* routeScene(pane, {
          kind: "link",
          index: snapshot(link),
          failed: false,
        });
        scene.mounted(FocusDetail, { _tag: "FocusUpdated" });
        scene.expect(open).toHaveAttribute("href", link.title);
        scene.expect(related).toHaveText(id);
        scene.click(HtmlLocator.role("button", { name: "Copy URL" }));
        scene.emitted(link.title);
      }
    }),
);
