import { attribute } from "@orumai/ui/view-attributes";
import { Html as BrowserHtml } from "effect/ui/html";
import { onRemove, applyAttributes } from "@orumai/ui/view-attributes";
import { Link } from "@orumai/core/links";
import {
  ellipsisIconPaths,
  ItemActionMenu,
  linkIconPaths,
  navigationLinks,
  outlineIcon as shellIcon,
  alert,
  avatar,
  buttonElement as button,
  buttonClassName,
  dialogFooterClassName,
  ActionMenu as DropdownMenu,
  empty,
  field,
  inputClassName,
  item,
  itemGroup,
  outlineIcon,
  skeleton,
  visuallyHiddenStatus,
} from "@orumai/ui";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { ItemIndex } from "./item-sync-contract.ts";
import { ItemId } from "./items-contract.ts";
import { LinksRoute } from "./links-route.ts";
import * as Links from "./links.ts";
import { websiteIconHostname, websiteIconPath } from "./website-icon-host.ts";
import {
  type ScreenSwitcherInputs,
  screenHeader,
  workspace,
} from "./workspace.ts";

type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const allLinksLabel = "All links";
const creationErrorId = `${Links.creationUrlId}-error`;
const browserInput = { "data-slot": "input" };
const View = UiSchema.TaggedEnum({
  List: {
    filter: Schema.String,
    activeMenu: Schema.NullOr(Schema.String),
    loadError: Schema.NullOr(Schema.String),
    loaded: Schema.Boolean,
    hasLinks: Schema.Boolean,
    rows: Schema.Array(Schema.Struct({ link: Link, details: Schema.Boolean })),
    deleteDisabled: Schema.Boolean,
  },
  Create: {
    draft: Links.Model.fields.creation,
    disabled: Schema.Boolean,
    saving: Schema.Boolean,
    blocked: Schema.Boolean,
  },
});
const Event = UiSchema.TaggedEnum({ Interacted: { message: Links.Message } });
const interact = (message: Links.Message) => Event.Interacted({ message });
type Interaction = typeof Event.Type;
type Builder = Html.H<Interaction>;

const savedAtTime = (savedAt: number, h: Builder) => {
  const date = new Date(savedAt);
  return Number.isFinite(date.getTime())
    ? h.time
        .attr("datetime", date.toISOString())
        .children(Links.formatSavedAt(savedAt))
    : undefined;
};

const list = (screen: typeof View.cases.List.Type, h: Builder) => {
  const loading = !screen.loaded && !screen.loadError;
  const emptyTitle =
    screen.rows.length || !screen.loaded
      ? null
      : screen.hasLinks
        ? "No links match your filter"
        : "No saved links yet";
  return h.div.class("links-list-content").children(
    visuallyHiddenStatus(loading ? "Loading links…" : (emptyTitle ?? ""), h),
    alert(
      {
        message: screen.loadError,
        severity: "error",
        announcement: "status",
        action: screen.loadError
          ? button(h, {
              variant: "outline",
              size: "sm",
              onPress: interact(Links.Message.Retried()),
            }).children("Retry")
          : undefined,
      },
      h,
    ),
    screen.hasLinks &&
      h.div.class("links-filter").children(
        h.input
          .class(inputClassName)
          .attrs({
            ...browserInput,
            id: Links.filterId,
            type: "search",
            "aria-label": "Filter saved links",
            placeholder: "Filter saved links",
          })
          .value(screen.filter)
          .on("input", ({ value }) =>
            interact(Links.Message.Filtered({ value })),
          ),
      ),
    screen.rows.length
      ? itemGroup(
          screen.rows.map(({ link: { id, url, savedAt }, details }) => {
            const hostname = websiteIconHostname(url);
            const rowLinkId = ItemActionMenu.rowLinkId(Links.actionsId, id);
            const menuId = `${Links.actionsId}-${encodeURIComponent(id)}`;
            const label = `Actions for ${url}`;
            const menuMessage = (
              message: (typeof ItemActionMenu.Message.Type)["message"],
            ) =>
              interact(
                Links.Message.GotActionMenu({
                  message: ItemActionMenu.Message.GotMenu({ key: id, message }),
                }),
              );
            return item(
              {
                key: id,
                title: url.replace(/^https?:\/\//i, ""),
                href: url,
                attributes: { "data-item-action-row": "" },
                linkAttributes: {
                  id: rowLinkId,
                  target: "_blank",
                  rel: "noopener noreferrer",
                },
                media: avatar(
                  h,
                  {
                    variant: "square",
                    src: hostname ? websiteIconPath(hostname) : null,
                    fallback: outlineIcon(h, linkIconPaths, 18),
                  },
                  id,
                ),
                description: savedAtTime(savedAt, h),
                action: h.div.class("saved-link-actions").children(
                  details &&
                    h.a
                      .attrs({
                        href: LinksRoute.Detail.href({ params: { id } }),
                        "aria-label": `Details for ${url}`,
                        "data-slot": "button",
                      })
                      .class(buttonClassName({ variant: "quiet", size: "sm" }))
                      .children("Details"),
                  DropdownMenu(h, {
                    key: id,
                    props: {
                      menuId,
                      label,
                      contextLabel: null,
                      rowLinkId,
                      hideRowTrigger: true,
                      open: screen.activeMenu === id,
                      triggerSize: "icon",
                      triggers: [{ label, iconPaths: ellipsisIconPaths }],
                      content: {
                        options: { side: "bottom", align: "end" },
                        items: Links.actions.map((action) => ({
                          ...action,
                          disabled:
                            action.action === "delete" && screen.deleteDisabled,
                        })),
                      },
                    },
                    onEmit: (event) => {
                      switch (event._tag) {
                        case "Opened":
                          return menuMessage({ _tag: "Opened" });
                        case "Closed":
                          return menuMessage({
                            _tag: "Closed",
                            focusLeft: event.focusLeft,
                          });
                        case "Picked":
                          return menuMessage({
                            _tag: "SelectedItem",
                            item: event.action,
                          });
                        case "Submenu":
                          return undefined;
                      }
                    },
                  }),
                ),
              },
              h,
            );
          }),
          h,
        )
      : emptyTitle
        ? empty(
            {
              title: emptyTitle,
              icon: outlineIcon(h, linkIconPaths),
              ...(screen.hasLinks
                ? {
                    action: button(h, {
                      variant: "outline",
                      size: "sm",
                      onPress: interact(
                        Links.Message.Filtered({
                          value: "",
                          restoreFocus: true,
                        }),
                      ),
                    }).children("Clear filter"),
                  }
                : { description: "Choose Link from the Create menu." }),
            },
            h,
          )
        : loading
          ? h.ul
              .class("workspace-list-skeleton")
              .attr("aria-hidden", "true")
              .children(
                Array.from({ length: 4 }, (_, index) =>
                  h.li
                    .key(String(index))
                    .children(
                      skeleton(index % 2 ? "md" : "lg", h),
                      skeleton("sm", h),
                    ),
                ),
              )
          : undefined,
  );
};

const create = (
  { draft, disabled, blocked, saving }: typeof View.cases.Create.Type,
  h: Builder,
) => {
  if (!draft) return h.div;
  return h.form
    .class("link-create-form")
    .on("submit", interact(Links.Message.SubmittedCreate()), {
      preventDefault: "always",
    })
    .children(
      field(
        "Link URL",
        h.input
          .class(inputClassName)
          .attrs({
            ...browserInput,
            id: Links.creationUrlId,
            type: "text",
            inputmode: "url",
            autocapitalize: "off",
            spellcheck: "false",
            "aria-invalid": draft.validationError ? "true" : "false",
            "aria-describedby": draft.validationError
              ? creationErrorId
              : undefined,
            placeholder: "Paste a URL",
            enterkeyhint: "done",
            autofocus: "",
            required: "",
            readonly: disabled || saving ? "" : undefined,
          })
          .value(draft.url)
          .on("input", ({ value: url }) => interact(Links.Message.EditedCreateUrl({ url }))),
        h,
      ),
      draft.validationError &&
        h.p
          .attrs({ id: creationErrorId, role: "alert" })
          .children(draft.validationError),
      alert(
        { message: draft.saveError, severity: "error", announcement: "alert" },
        h,
      ),
      h.div
        .class(dialogFooterClassName)
        .attr("data-slot", "dialog-footer")
        .children(
          button(h, {
            variant: "outline",
            props: { disabled: saving },
            onPress: interact(Links.Message.ClosedCreate()),
          }).children("Cancel"),
          button(h, {
            props: {
              type: "submit",
              focusableWhenDisabled: saving,
              disabled: disabled || blocked || !draft.url.trim(),
            },
          }).children(saving ? "Saving…" : "Save link"),
        ),
    );
};

const LinksView = Html.component({
  name: "LinksView",
  props: Schema.Struct({ screen: Schema.NullOr(View) }),
  model: Schema.Void,
  message: Event,
  events: Event,
}).make({
  init: () => undefined,
  update: { Interacted: ($, event) => $.emit(event) },
  view: (h) =>
    h.props.screen
      ? View.match(h.props.screen, {
          List: (screen) => list(screen, h),
          Create: (screen) => create(screen, h),
        })
      : h.div,
});

const hosted = <Parent>(
  screen: typeof View.Type,
  h: HtmlBuilder<Parent>,
  emit: (message: Links.Message) => NoInfer<Parent>,
) => {
  return applyAttributes(h.div, [attribute("class", "links-view")]).children(
    LinksView(h, {
      key: screen._tag,
      props: { screen: screen },
      onEmit: { Interacted: ({ message }) => emit(message) },
    }),
  );
};

export const createView = <Parent>(
  model: Links.Model,
  { disabled, blocked }: { disabled: boolean; blocked: boolean },
  h: HtmlBuilder<Parent>,
  emit: (message: Links.Message) => NoInfer<Parent>,
) =>
  hosted(
    View.Create({
      draft: model.creation,
      saving: Links.writingCreation(model),
      disabled,
      blocked: blocked || model.request !== null,
    }),
    h,
    emit,
  );

export const listView = <Parent>(
  model: Links.Model,
  {
    index,
    screenSwitcher,
    disabled,
  }: ScreenSwitcherInputs & { index: ItemIndex | null; disabled: boolean },
  h: HtmlBuilder<Parent>,
  emit: (message: Links.Message) => NoInfer<Parent>,
) => {
  const records = Links.linksFor(model, index);
  const details = new Map(
    index?.items
      .filter(({ kind }) => kind === "link")
      .map((row) => [row.id, row]),
  );
  return workspace(
    {
      className: "links-workspace",
      layout: "stacked",
      attributes: [onRemove(h, emit(Links.Message.UnmountedLinks()))],
      header: screenHeader(
        {
          screenSwitcher,
          title: allLinksLabel,
          feedback: [
            h.p
              .class("workspace-header-progress")
              .attr("role", "status")
              .children([
                model.request?.kind === "delete" ? "Deleting link…" : "",
              ]),
          ],
        },
        h,
      ),
      sidebar: {
        switcher: screenSwitcher,
        content: navigationLinks(
          {
            label: "Links navigation",
            variant: "sidebar",
            destinations: [
              {
                href: LinksRoute.List.href(),
                label: allLinksLabel,
                icon: shellIcon(h, linkIconPaths),
                current: true,
              },
            ],
          },
          h,
        ),
      },
      list: h.section
        .class("workspace-list")
        .attr("aria-label", "Saved links")
        .children([
          h.div.class("workspace-results").children([
            hosted(
              View.List({
                filter: model.filter,
                activeMenu: model.actions.row?.menu.isOpen
                  ? model.actions.row.key
                  : null,
                loadError: model.loadError,
                loaded: records !== null,
                hasLinks: Boolean(records?.length),
                rows: Links.visibleLinks(model.filter, records).map((link) => {
                  const row = details.get(link.id);
                  return {
                    link,
                    details:
                      Schema.is(ItemId)(link.id) &&
                      row?.title === link.url &&
                      row.savedAt === link.savedAt,
                  };
                }),
                deleteDisabled: disabled || model.request !== null,
              }),
              h,
              emit,
            ),
          ]),
        ]),
      hasSelection: false,
    },
    h,
  );
};
