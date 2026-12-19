import { Html as BrowserHtml } from "effect/ui/html";
import {
  type Attribute,
  applyAttributes,
  attribute,
  key,
} from "./view-attributes.ts";
import * as stylex from "@stylexjs/stylex";
import type { View } from "effect/ui";
import type { Html as EffectHtml } from "effect/ui/html";
import {
  effectItem,
  effectItemGroup,
  item,
  itemGroup,
  type ItemProps,
} from "./item.ts";
import { effectSkeleton, skeleton } from "./skeleton.ts";
import { controls, listRows } from "./tokens.stylex.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const styles = stylex.create({
  table: {
    inlineSize: "100%",
    tableLayout: "fixed",
    borderCollapse: "separate",
    borderSpacing: `0 ${listRows.gap}`,
    fontSize: "0.875rem",
  },
  row: { position: "relative" },
  cell: {
    boxSizing: "border-box",
    paddingBlock: listRows.paddingBlock,
    paddingInline: listRows.paddingInline,
    textAlign: "start",
  },
  columnHeading: {
    position: "sticky",
    zIndex: 2,
    insetBlockStart: 0,
    backgroundColor: controls.surface,
    color: controls.mutedForeground,
    fontWeight: 500,
  },
  dataCell: {
    blockSize: { "@media (pointer: coarse)": "2.75rem" },
    borderStartStartRadius: { ":first-child": controls.radius },
    borderEndStartRadius: { ":first-child": controls.radius },
    borderStartEndRadius: { ":last-child": controls.radius },
    borderEndEndRadius: { ":last-child": controls.radius },
    backgroundColor: {
      [stylex.when.ancestor(':has([aria-current="page"])')]: controls.selected,
      [stylex.when.ancestor(':focus-within:not(:has([aria-current="page"]))')]:
        controls.hover,
      "@media (hover: hover)": {
        [stylex.when.ancestor(':hover:not(:has([aria-current="page"]))')]:
          controls.hover,
      },
    },
  },
  actions: { inlineSize: "3rem", paddingInline: 0, textAlign: "center" },
  action: { position: "relative", zIndex: 1, display: "inline-flex" },
  link: {
    display: "flex",
    alignItems: "center",
    gap: "0.5rem",
    color: controls.foreground,
    fontWeight: 600,
    textDecoration: "none",
    content: { "::after": '""' },
    position: { "::after": "absolute" },
    inset: { "::after": 0 },
    borderRadius: { "::after": controls.radius },
    outline: {
      ":focus-visible": "none",
      ":focus-visible::after": `2px solid ${controls.focus}`,
    },
    outlineOffset: { ":focus-visible::after": -2 },
  },
  media: { display: "inline-flex", flexShrink: 0 },
  title: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  groups: {
    display: "grid",
    gridTemplateColumns: "minmax(0,1fr)",
    gap: "0.75rem",
  },
  groupHeading: {
    margin: 0,
    paddingBlockStart: "0.875rem",
    paddingBlockEnd: "0.25rem",
    paddingInline: listRows.paddingInline,
    textAlign: "start",
    fontSize: "0.875rem",
    fontWeight: 600,
    color: controls.foreground,
    overflowWrap: "anywhere",
  },
  groupCount: {
    display: "inline-block",
    textAlign: "center",
    backgroundColor: controls.mutedSurface,
    borderRadius: controls.pillRadius,
    minInlineSize: "1.25rem",
    lineHeight: "1.25rem",
    fontSize: "0.75rem",
    marginInlineStart: "0.5rem",
    fontWeight: 400,
    color: controls.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
});

const classNames = (base?: string, extra?: string) =>
  [base, extra].filter(Boolean).join(" ");

type CollectionLinkProps<Message> = {
  href: string;
  title: string;
  media?: Html;
  attributes?: readonly Attribute<Message>[];
  className?: string;
};

// The native link fills the row. Keep controls in their own cells above it.
export const collectionLink = <Message>(
  props: CollectionLinkProps<Message>,
  h: HtmlBuilder<Message>,
): Html =>
  applyAttributes(h.a, [
    attribute("data-slot", "collection-link"),
    attribute(
      "class",
      classNames(stylex.props(styles.link).className, props.className),
    ),
    attribute("href", props.href),
    attribute("title", props.title),
    ...(props.attributes ?? []),
  ]).children([
    ...(props.media
      ? [
          h.span
            .class(stylex.props(styles.media).className ?? "")
            .attr("aria-hidden", `${true}`)
            .children([props.media]),
        ]
      : []),
    h.span
      .class(stylex.props(styles.title).className ?? "")
      .children([props.title]),
  ]);

type Ordering<Row> = {
  rows: readonly Row[];
  compare?: (a: Row, b: Row) => number;
  groupBy?: (row: Row) => { key: string; label: string };
};

export const collectionGroups = <Row>({
  rows,
  compare,
  groupBy,
}: Ordering<Row>) => {
  const ordered = compare ? rows.toSorted(compare) : rows;
  if (!groupBy) return [{ key: "all", label: null, rows: ordered }];
  const groups = new Map<string, { key: string; label: string; rows: Row[] }>();
  for (const row of ordered) {
    const { key, label } = groupBy(row);
    const group = groups.get(key);
    if (group) group.rows.push(row);
    else groups.set(key, { key, label, rows: [row] });
  }
  return [...groups.values()];
};

export type CollectionColumn<Row> = {
  key: string;
  label: string;
  hideLabel?: boolean;
  className?: string;
  cell: (row: Row) => Html;
  placeholder?: (index: number) => Html;
};

type CollectionRows<Row> = Ordering<Row> & {
  key: (row: Row) => string;
  action?: (row: Row) => Html;
  empty?: Html;
};

type CollectionProps<Row, Message> = CollectionRows<Row> &
  (
    | {
        layout: "list";
        row: (row: Row) => Omit<ItemProps<Message>, "key" | "action">;
        loading?: Html;
      }
    | {
        layout: "table";
        label: string;
        className?: string;
        rowClassName?: string;
        rowAttributes?: (row: Row) => readonly Attribute<Message>[];
        columns: readonly CollectionColumn<Row>[];
        loading?: boolean;
      }
  );

export const collection = <Row, Message>(
  props: CollectionProps<Row, Message>,
  h: HtmlBuilder<Message>,
): Html => {
  if (!props.rows.length && !props.loading) return props.empty ?? null;
  const groups = collectionGroups(props);
  const heading = (label: string, count: number) => [
    label,
    h.span
      .class(stylex.props(styles.groupCount).className ?? "")
      .children([String(count)]),
  ];
  const headingAttributes = (label: string, count: number) => [
    attribute("class", stylex.props(styles.groupHeading).className ?? ""),
    attribute("aria-label", `${label}, ${count}`),
  ];
  if (props.layout === "list") {
    if (!props.rows.length) return props.loading ?? null;
    const lists = groups.map(({ key, label, rows }) => {
      const list = itemGroup(
        rows.map((row) =>
          item(
            {
              ...props.row(row),
              key: props.key(row),
              action: props.action?.(row),
            },
            h,
          ),
        ),
        h,
      );
      return label === null
        ? list
        : h.section
            .key(key)
            .attr("aria-label", label)
            .children([
              applyAttributes(
                h.h2,
                headingAttributes(label, rows.length),
              ).children(heading(label, rows.length)),
              list,
            ]);
    });
    return props.groupBy
      ? h.div
          .attr("data-slot", "collection-groups")
          .class(stylex.props(styles.groups).className ?? "")
          .children(lists)
      : (lists[0] ?? null);
  }

  const { columns, action } = props;
  const fields: readonly CollectionColumn<Row>[] = action
    ? [
        ...columns,
        {
          key: "actions",
          label: "Actions",
          hideLabel: true,
          cell: (row) =>
            h.div
              .class(stylex.props(styles.action).className ?? "")
              .children([action(row)]),
          placeholder: () => null,
        },
      ]
    : columns;
  const attributes = (column: CollectionColumn<Row>, header: boolean) => [
    key(column.key),
    attribute("data-column", column.key),
    attribute(
      "class",
      classNames(
        stylex.props(
          styles.cell,
          header ? styles.columnHeading : styles.dataCell,
          column.key === "actions" && styles.actions,
        ).className,
        column.className,
      ),
    ),
  ];
  const headings = fields.map((column) =>
    applyAttributes(h.th, [
      ...attributes(column, true),
      attribute("scope", "col"),
      ...(column.hideLabel ? [attribute("aria-label", column.label)] : []),
    ]).children(column.hideLabel ? [] : [column.label]),
  );
  const cells = fields.map((column) => ({
    attributes: attributes(column, false),
    cell: column.cell,
    placeholder: column.placeholder,
  }));
  const rowClass = attribute(
    "class",
    classNames(
      stylex.props(stylex.defaultMarker(), styles.row).className,
      props.rowClassName,
    ),
  );
  const rowView = (row: Row) =>
    applyAttributes(h.tr, [
      key(props.key(row)),
      rowClass,
      ...(props.rowAttributes?.(row) ?? []),
    ]).children(
      cells.map(({ attributes, cell }) =>
        applyAttributes(h.td, attributes).children([cell(row)]),
      ),
    );
  const placeholders = () =>
    h.tbody.children(
      Array.from({ length: 4 }, (_, index) =>
        h.tr
          .key(String(index))
          .children(
            cells.map(({ attributes, placeholder }) =>
              applyAttributes(h.td, attributes).children([
                placeholder ? placeholder(index) : skeleton("md", h),
              ]),
            ),
          ),
      ),
    );
  const loading = props.loading && !props.rows.length;
  const bodies = loading
    ? [placeholders()]
    : groups.map(({ key, label, rows }) =>
        h.tbody.key(key).children([
          label === null
            ? null
            : h.tr.children([
                // Spanning every column would reserve space for columns
                // hidden by container queries on compact screens.
                applyAttributes(h.th, [
                  ...headingAttributes(label, rows.length),
                  attribute("scope", "rowgroup"),
                ]).children(heading(label, rows.length)),
              ]),
          ...rows.map(rowView),
        ]),
      );
  return applyAttributes(h.table, [
    attribute("data-slot", "collection-table"),
    attribute(
      "class",
      classNames(stylex.props(styles.table).className, props.className),
    ),
    loading
      ? attribute("aria-hidden", true)
      : attribute("aria-label", props.label),
  ]).children([h.thead.children([h.tr.children(headings)]), ...bodies]);
};

// Use the same primary destination and row actions in both presentations.
export const linkedCollection = <Row, Message>(
  props: CollectionRows<Row> & {
    layout: "list" | "table";
    link: (row: Row) => CollectionLinkProps<Message>;
    rowAttributes?: (row: Row) => readonly Attribute<Message>[];
    list?: {
      description?: (row: Row) => Html | undefined;
      linkAttributes?: (row: Row) => readonly Attribute<Message>[];
      loading?: Html;
    };
    table: {
      label: string;
      primary: Omit<CollectionColumn<Row>, "cell">;
      columns: readonly CollectionColumn<Row>[];
      loading?: boolean;
    };
  },
  h: HtmlBuilder<Message>,
): Html => {
  const { layout, link, rowAttributes, list, table } = props;
  if (layout === "list")
    return collection(
      {
        ...props,
        layout,
        loading: list?.loading,
        row: (row) => {
          const { href, title, media, attributes } = link(row);
          return {
            href,
            title,
            media,
            description: list?.description?.(row),
            attributes: rowAttributes?.(row),
            linkAttributes: [
              ...(attributes ?? []),
              ...(list?.linkAttributes?.(row) ?? []),
            ],
          };
        },
      },
      h,
    );
  return collection(
    {
      ...props,
      layout,
      label: table.label,
      loading: table.loading,
      columns: [
        { ...table.primary, cell: (row) => collectionLink(link(row), h) },
        ...table.columns,
      ],
    },
    h,
  );
};

type EffectColumn<Row, Message> = Omit<
  CollectionColumn<Row>,
  "cell" | "placeholder"
> & {
  cell: (row: Row) => View.Input<NoInfer<Message>>;
  placeholder?: (index: number) => View.Input<NoInfer<Message>>;
};

export const effectCollectionLink = <Message>(
  props: {
    href: string;
    title: string;
    className?: string;
    media?: View.Input<NoInfer<Message>>;
    attributes?: Readonly<Record<string, string | undefined>>;
  },
  h: EffectHtml.H<Message>,
) =>
  h.a
    .class(classNames(stylex.props(styles.link).className, props.className))
    .attrs({
      href: props.href,
      title: props.title,
      "data-slot": "collection-link",
      ...props.attributes,
    })
    .children(
      "media" in props &&
        h.span
          .class(stylex.props(styles.media).className ?? "")
          .attr("aria-hidden", "true")
          .children(props.media),
      h.span
        .class(stylex.props(styles.title).className ?? "")
        .children(props.title),
    );

export const effectCollectionTable = <Row, Message>(
  {
    label,
    className,
    rowClassName,
    rows,
    key,
    columns,
    rowAttributes,
    groupBy,
  }: Ordering<Row> & {
    label: string;
    className?: string;
    rowClassName?: string;
    key: (row: Row) => string;
    columns: readonly EffectColumn<Row, Message>[];
    rowAttributes?: (row: Row) => Readonly<Record<string, string | undefined>>;
  },
  h: EffectHtml.H<Message>,
) => {
  const columnClass = (column: EffectColumn<Row, Message>, header: boolean) =>
    classNames(
      stylex.props(
        styles.cell,
        header ? styles.columnHeading : styles.dataCell,
        column.key === "actions" && styles.actions,
      ).className,
      column.className,
    );
  const rowClass = classNames(
    stylex.props(stylex.defaultMarker(), styles.row).className,
    rowClassName,
  );
  const placeholders = () =>
    h.tbody.children(
      Array.from({ length: 4 }, (_, index) =>
        h.tr.key(String(index)).children(
          columns.map((column) =>
            h.td
              .key(column.key)
              .attr("data-column", column.key)
              .class(columnClass(column, false))
              .children(
                column.placeholder
                  ? column.placeholder(index)
                  : effectSkeleton("md", h),
              ),
          ),
        ),
      ),
    );
  return h.table
    .class(classNames(stylex.props(styles.table).className, className))
    .attrs({
      "data-slot": "collection-table",
      "aria-hidden": rows.length ? undefined : "true",
      "aria-label": rows.length ? label : undefined,
    })
    .children(
      h.thead.children(
        h.tr.children(
          columns.map((column) =>
            h.th
              .key(column.key)
              .class(columnClass(column, true))
              .attrs({
                "data-column": column.key,
                scope: "col",
                "aria-label": column.hideLabel ? column.label : undefined,
              })
              .children(column.hideLabel ? undefined : column.label),
          ),
        ),
      ),
      rows.length
        ? collectionGroups({ rows, groupBy }).map((group) =>
            h.tbody.key(group.key).children(
              group.label &&
                h.tr.children(
                  h.th
                    .attrs({
                      scope: "rowgroup",
                      "aria-label": `${group.label}, ${group.rows.length}`,
                    })
                    .class(stylex.props(styles.groupHeading).className ?? "")
                    .children(
                      group.label,
                      h.span
                        .class(stylex.props(styles.groupCount).className ?? "")
                        .children(String(group.rows.length)),
                    ),
                ),
              group.rows.map((row) =>
                h.tr
                  .key(key(row))
                  .class(rowClass)
                  .attrs(rowAttributes?.(row) ?? {})
                  .children(
                    columns.map((column) =>
                      h.td
                        .key(column.key)
                        .attr("data-column", column.key)
                        .class(columnClass(column, false))
                        .children(column.cell(row)),
                    ),
                  ),
              ),
            ),
          )
        : placeholders(),
    );
};

export const effectLinkedCollection = <Row, Message>(
  {
    layout,
    key,
    rows,
    groupBy,
    link,
    rowAttributes,
    action,
    description,
    empty,
    loading,
    listSkeleton,
    label,
    primary,
    columns,
  }: {
    layout: "list" | "table";
    key: (row: Row) => string;
    rows: readonly Row[];
    groupBy?: Ordering<Row>["groupBy"];
    link: (row: Row) => {
      href: string;
      title: string;
      media: View.Input<NoInfer<Message>>;
      attributes: Readonly<Record<string, string | undefined>>;
    };
    rowAttributes?: (row: Row) => Readonly<Record<string, string | undefined>>;
    action?: (row: Row) => View.Input<NoInfer<Message>>;
    description?: (row: Row) => View.Input<NoInfer<Message>>;
    empty?: View.Input<NoInfer<Message>>;
    loading?: boolean;
    listSkeleton?: View.Input<NoInfer<Message>>;
    label: string;
    primary: { key: string; label: string };
    columns: readonly EffectColumn<Row, Message>[];
  },
  h: EffectHtml.H<Message>,
) => {
  if (!rows.length && !loading) return empty;
  const heading = (label: string, count: number) => [
    label,
    h.span
      .class(stylex.props(styles.groupCount).className ?? "")
      .children(String(count)),
  ];
  const headingAttrs = (label: string, count: number) => ({
    "aria-label": `${label}, ${count}`,
  });
  const list = (rows: readonly Row[]) =>
    effectItemGroup(
      rows.map((row) => {
        const { attributes, ...destination } = link(row);
        return effectItem(
          {
            ...destination,
            key: key(row),
            attributes: rowAttributes?.(row),
            linkAttributes: attributes,
            action: action?.(row),
            description: description?.(row),
          },
          h,
        );
      }),
      h,
    );
  if (layout === "list") {
    if (!rows.length) return listSkeleton;
    return groupBy
      ? h.div
          .attr("data-slot", "collection-groups")
          .class(stylex.props(styles.groups).className ?? "")
          .children(
            ...collectionGroups({ rows, groupBy }).map(({ key, label, rows }) =>
              h.section
                .key(key)
                .attr("aria-label", label ?? undefined)
                .children(
                  label &&
                    h.h2
                      .attrs(headingAttrs(label, rows.length))
                      .class(stylex.props(styles.groupHeading).className ?? "")
                      .children(...heading(label, rows.length)),
                  list(rows),
                ),
            ),
          )
      : list(rows);
  }

  return effectCollectionTable<Row, Message>(
    {
      label,
      rows,
      key,
      rowAttributes,
      groupBy,
      columns: [
        { ...primary, cell: (row) => effectCollectionLink(link(row), h) },
        ...columns,
        ...(action
          ? [
              {
                key: "actions",
                label: "Actions",
                hideLabel: true,
                cell: (row: Row) =>
                  h.div
                    .class(stylex.props(styles.action).className ?? "")
                    .children(action(row)),
                placeholder: () => undefined,
              },
            ]
          : []),
      ],
    },
    h,
  );
};
