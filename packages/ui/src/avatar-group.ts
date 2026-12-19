import { Html as BrowserHtml } from "effect/ui/html";
import {
  applyAttributes,
  key as elementKey,
  attribute,
} from "./view-attributes.ts";
import * as stylex from "@stylexjs/stylex";
import type { View } from "effect/ui";
import type { Html as EffectHtml } from "effect/ui/html";
import { controls } from "./tokens.stylex.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const styles = stylex.create({
  group: { display: "inline-flex", alignItems: "center" },
  interactiveGroup: {
    display: "flex",
    flexWrap: "wrap",
    rowGap: "0.25rem",
    paddingInlineStart: "0.375rem",
  },
  member: {
    display: "grid",
    placeItems: "center",
    boxSizing: "border-box",
    border: `2px solid ${controls.surface}`,
    borderRadius: "50%",
    flexShrink: 0,
  },
  overlap: { marginInlineStart: "-0.375rem" },
  interactiveMember: { position: "relative", zIndex: { ":focus-within": 1 } },
  overflow: {
    blockSize: "1.75rem",
    minInlineSize: "1.75rem",
    paddingInline: "0.1875rem",
    backgroundColor: controls.hover,
    color: controls.mutedForeground,
    fontSize: "0.6875rem",
    fontWeight: 600,
  },
});

type Avatar = Readonly<{ key: string; label: string; picture: Html }>;
const visibleLimit = 5;

// Crease's small AvatarGroup overlap and overflow chip.
export const avatarGroup = <Message>(
  avatars: ReadonlyArray<Avatar>,
  h: HtmlBuilder<Message>,
  interactiveLabel?: string,
  limit?: number,
): Html => {
  const interactive = interactiveLabel !== undefined;
  const visible = avatars.slice(
    0,
    limit ?? (interactive ? avatars.length : visibleLimit),
  );
  const hidden = avatars.slice(visible.length);
  return h.div
    .attr("data-slot", "avatar-group")
    .attr("role", interactive ? "group" : "img")
    .attr(
      "aria-label",
      interactiveLabel ?? avatars.map(({ label }) => label).join(", "),
    )
    .class(
      stylex.props(styles.group, interactive && styles.interactiveGroup)
        .className ?? "",
    )
    .children([
      ...visible.map(({ key, label, picture }, index) =>
        applyAttributes(h.span, [
          elementKey(key),
          ...(interactive
            ? []
            : [attribute("title", label), attribute("aria-hidden", true)]),
          attribute(
            "class",
            stylex.props(
              styles.member,
              (interactive || index > 0) && styles.overlap,
              interactive && styles.interactiveMember,
            ).className ?? "",
          ),
        ]).children([picture]),
      ),
      ...(hidden.length
        ? [
            h.span
              .attr("data-slot", "avatar-group-overflow")
              .attr("title", hidden.map(({ label }) => label).join("\n"))
              .attr("aria-hidden", `${true}`)
              .class(
                stylex.props(styles.member, styles.overlap, styles.overflow)
                  .className ?? "",
              )
              .children([`+${hidden.length}`]),
          ]
        : []),
    ]);
};

export const effectAvatarGroup = <Message>(
  avatars: ReadonlyArray<
    Omit<Avatar, "picture"> & { picture: View.Input<NoInfer<Message>> }
  >,
  h: EffectHtml.H<Message>,
  label: string,
  limit = avatars.length,
) => {
  const hidden = avatars.slice(limit);
  return h.div
    .attrs({ "data-slot": "avatar-group", role: "group", "aria-label": label })
    .class(stylex.props(styles.group, styles.interactiveGroup).className ?? "")
    .children(
      avatars.slice(0, limit).map(({ key, picture }) =>
        h.span
          .key(key)
          .class(
            stylex.props(
              styles.member,
              styles.overlap,
              styles.interactiveMember,
            ).className ?? "",
          )
          .children(picture),
      ),
      hidden.length > 0 &&
        h.span
          .attrs({
            "data-slot": "avatar-group-overflow",
            title: hidden.map(({ label }) => label).join("\n"),
            "aria-hidden": "true",
          })
          .class(
            stylex.props(styles.member, styles.overlap, styles.overflow)
              .className ?? "",
          )
          .children(`+${hidden.length}`),
    );
};
