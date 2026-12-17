import * as stylex from "@stylexjs/stylex";
import { Effect, Layer, Schema, Stream } from "effect";
import { UiSchema } from "effect/ui";
import { BrowserHost, Html as EffectHtml } from "effect/ui/html";
import { Autocomplete } from "effect/ui/kit";
import { CustomElement } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import * as Mount from "foldkit/mount";
import {
  CommandItem,
  commandMenuStyles as styles,
  matchesCommand,
} from "./command-menu-styles.ts";
import { searchIconPaths } from "./icons.ts";
import { popupListStyles } from "./popup-list.ts";

const Config = Schema.Struct({
  id: Schema.String,
  items: Schema.Array(CommandItem),
  groups: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
  ),
  query: Schema.optionalKey(Schema.String),
  searchLabel: Schema.String,
  listLabel: Schema.String,
  emptyMessage: Schema.String,
  maxLength: Schema.optionalKey(Schema.Number),
  searchAtTop: Schema.Boolean,
  readOnly: Schema.Boolean,
});
const Events = UiSchema.TaggedEnum({
  Queried: { query: Schema.String },
  Picked: { value: Schema.String },
});
const element = CustomElement.define({
  tag: "orumai-command-menu",
  properties: { config: Config },
  events: { picked: Events.cases.Picked, queried: Events.cases.Queried },
});

export const CommandMenu = EffectHtml.component({
  name: "OrumaiCommandMenu",
  props: Schema.Struct(element.properties),
  model: Schema.Struct({ query: Schema.String }),
  message: Events,
  events: Events,
}).make({
  init: ({ props }) => ({ query: props.config.query ?? "" }),
  update: {
    Queried: ($, event) => $.evolve({ query: event.query }).emit(event),
    Picked: ($, event) => $.emit(event),
  },
  view: (h, { query }) => {
    const {
      id,
      items,
      query: resultsQuery,
      searchLabel,
      listLabel,
      emptyMessage,
      maxLength,
      searchAtTop,
      readOnly,
    } = h.props.config;
    const commands = new Map(items.map((item) => [item.value, item]));
    // Keep the input responsive while the caller supplies results for the new query.
    const waitingForResults =
      resultsQuery !== undefined && resultsQuery !== query;
    const matches =
      resultsQuery === undefined
        ? items.filter(({ label }) => matchesCommand(query, label))
        : waitingForResults
          ? []
          : items;
    const icon = (paths: readonly string[]) =>
      h.svg
        .class(stylex.props(styles.icon).className ?? "")
        .attrs({
          "aria-hidden": "true",
          viewBox: "0 0 24 24",
          width: "16",
          height: "16",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "2",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        })
        .children(...paths.map((path) => h.path.attr("d", path)));
    return Autocomplete(h, {
      key: id,
      props: {
        id: `${id}-input`,
        inline: true,
        open: false,
        value: query,
        readOnly,
        // Autocomplete emits the item's label when picked. Use its stable key
        // so separately displayed command labels can repeat.
        items: matches.map(({ value, group }) => ({
          value,
          label: value,
          ...(group && { group }),
        })),
        filter: "none",
        autoHighlight: "always",
        loopFocus: false,
      },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => undefined,
        Highlighted: () => undefined,
        Settled: () => undefined,
        Updated: ({ value, reason }) => {
          if (reason === "item-press") return Events.Picked({ value });
          if (reason === "input-change")
            return Events.Queried({ query: value });
          return undefined;
        },
      },
      view: (parts) =>
        h.div
          .class(stylex.props(styles.palette).className ?? "")
          .attr("data-slot", "command")
          .children(
            h.div
              .class(
                stylex.props(styles.search, searchAtTop && styles.searchAtTop)
                  .className ?? "",
              )
              .attr("data-slot", "command-header")
              .children(
                icon(searchIconPaths),
                parts.input(
                  h.input
                    .class(stylex.props(styles.input).className ?? "")
                    .attrs({
                      "aria-label": searchLabel,
                      "data-slot": "command-input",
                      autofocus: "",
                      maxlength:
                        maxLength === undefined ? undefined : String(maxLength),
                      placeholder: searchLabel,
                    }),
                ),
              ),
            parts
              .empty(h.div.class(stylex.props(styles.empty).className ?? ""))
              .children(waitingForResults ? "Searching…" : emptyMessage),
            parts
              .list(
                h.div
                  .class(stylex.props(styles.list).className ?? "")
                  .attr("aria-label", listLabel),
              )
              .children(
                ...parts.groups.flatMap(({ key, items }) => {
                  const options = items.map(({ value }) => {
                    const command = commands.get(value)!;
                    return parts
                      .item({
                        value,
                        element: h.div
                          .key(value)
                          .class(stylex.props(styles.item).className ?? "")
                          .attrs({
                            "data-slot": "command-item",
                            "data-command-value": value,
                          }),
                      })
                      .children(
                        command.iconPaths && icon(command.iconPaths),
                        h.span
                          .class(stylex.props(styles.label).className ?? "")
                          .children(command.label),
                        command.detail &&
                          h.span
                            .class(stylex.props(styles.detail).className ?? "")
                            .children(command.detail),
                      );
                  });
                  const group = h.props.config.groups?.find(
                    ({ id }) => id === key,
                  );
                  if (!group) return options;
                  return [
                    parts
                      .group({ group: group.id, element: h.div })
                      .key(group.id)
                      .children(
                        parts
                          .groupLabel({
                            group: group.id,
                            element: h.div.class(
                              stylex.props(popupListStyles.heading).className ??
                                "",
                            ),
                          })
                          .children(group.label),
                        ...options,
                      ),
                  ];
                }),
              ),
          ),
    });
  },
});

export const registerCommandMenu = () => {
  if (customElements.get(element.tag)) return;
  BrowserHost.defineElement(element.tag, CommandMenu, {
    props: {
      config: {
        id: "",
        items: [],
        searchLabel: "",
        listLabel: "",
        emptyMessage: "",
        readOnly: false,
        searchAtTop: true,
      },
    },
  }).pipe(Layer.launch, Effect.runFork);
};

export const createCommandMenu = (
  activation?: Readonly<{ value: string; run: () => void }>,
) => {
  const BindActivation = Mount.defineStream("BindCommandMenuActivation", {
    messages: [Schema.Never],
    execute: ({ element: root }) =>
      Stream.callback<never>(() =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const listeners = new AbortController();
            const options = { capture: true, signal: listeners.signal };
            const activate = (item: Element | null) => {
              if (
                item &&
                root.contains(item) &&
                item.getAttribute("data-command-value") === activation?.value
              )
                activation?.run();
            };
            // The native picker needs the original trusted gesture before the kit emits its selection.
            root.addEventListener(
              "click",
              ({ target }) => {
                if (target instanceof Element)
                  activate(target.closest("[data-command-value]"));
              },
              options,
            );
            root.addEventListener(
              "keydown",
              (event) => {
                if (!(event instanceof KeyboardEvent)) return;
                const { target } = event;
                if (
                  event.key !== "Enter" ||
                  event.repeat ||
                  event.isComposing ||
                  event.altKey ||
                  event.ctrlKey ||
                  event.metaKey ||
                  event.shiftKey ||
                  !(target instanceof HTMLInputElement) ||
                  target.dataset.slot !== "command-input"
                )
                  return;
                const id = target.getAttribute("aria-activedescendant");
                if (id) activate(root.ownerDocument.getElementById(id));
              },
              options,
            );
            return listeners;
          }),
          (listeners) => Effect.sync(() => listeners.abort()),
        ),
      ),
  });

  return <ParentMessage>(
    {
      id,
      items,
      searchLabel = "Search commands",
      listLabel = "Commands",
      emptyMessage = "No commands found.",
      searchAtTop = true,
      readOnly = false,
      onQuery,
      onPick,
      ...config
    }: Readonly<{
      id: string;
      items: readonly CommandItem[];
      groups?: readonly { id: string; label: string }[];
      searchLabel?: string;
      listLabel?: string;
      emptyMessage?: string;
      searchAtTop?: boolean;
      readOnly?: boolean;
      maxLength?: number;
      onPick: (value: string) => ParentMessage;
    }> &
      (
        | { query?: never; onQuery?: never }
        | { query: string; onQuery: (query: string) => ParentMessage }
      ),
    h: HtmlBuilder<ParentMessage>,
  ) => {
    const view = element.withMessage(h);
    const commandMenu = view([
      h.Key(id),
      h.Class(stylex.props(styles.root).className ?? ""),
      view.Config({
        ...config,
        id,
        items,
        searchLabel,
        listLabel,
        emptyMessage,
        searchAtTop,
        readOnly,
      }),
      ...(onQuery ? [view.OnQueried(({ query }) => onQuery(query))] : []),
      view.OnPicked(({ value }) => onPick(value)),
    ]);
    return activation
      ? h.div([h.OnMount(BindActivation())], [commandMenu])
      : commandMenu;
  };
};

export const commandMenu = createCommandMenu();
