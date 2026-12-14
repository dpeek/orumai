# Components and style system

Use Crease UI's StyleX components as the reference for Orumai. Keep reusable
component styles and states in StyleX, and use Orumai's shared typed tokens for
their theme values. Apply this pattern as each workflow is updated.

## Compose with Crease

- Start with the components exported by [`@orumai/ui`](src/index.ts). For a missing
  component or variant, start from the Crease StyleX source at the revision in
  [Third-party notices](THIRD_PARTY_NOTICES.md). Follow its slots, defaults, and
  interaction behavior. Check the installed Foldkit API when adapting a primitive.
- Keep shared component variations in `packages/ui`. Use the existing variant or
  size when it fits. A feature can compose components and control their placement
  in the page.
- Prefer the shared Field and styled native controls for ordinary forms. Preserve
  labels, accessible names, form submission, autocomplete, and any date or file
  semantics when changing a control.

## Theme and tokens

In StyleX, reference the semantic roles from [`tokens.stylex.ts`](src/tokens.stylex.ts).
Use roles such as `controls.surface`, `controls.border`, and `controls.focus` so
components respond to the same theme. When a reusable role is missing, add it to
the shared token module and map it to a CSS custom property. Define light and dark
values in [shared theme CSS](src/theme.css). The web app, MCP consent page, and
extension popup all load this theme. Use separate roles for primary actions,
keyboard focus, hover, selection, and status.

Use `controls.radius` for text fields, text input groups, rows, and overlays.
Use `controls.pillRadius` for standalone buttons and select controls.

Aim for the restrained look of the Macro reference. Use neutral surfaces, subtle
borders, readable text, and one prominent primary action. Start with Crease's
component spacing and radius. Keep keyboard focus clearly visible. Tune color
and other theme values centrally so dialogs, menus, and inputs stay consistent.
Review app-wide theme changes across surfaces in their own change.

## Where styles live

| Style                                                                             | Home                                            |
| --------------------------------------------------------------------------------- | ----------------------------------------------- |
| Component appearance, sizes, variants, focus, hover, selected and disabled states | StyleX in `packages/ui`                         |
| Theme values, document defaults, and resets                                       | Theme and root CSS                              |
| Feature layout, responsive columns, and placement of components on a screen       | Feature CSS using shared variables where needed |
| Per-instance values such as a Calendar event's time position                      | CSS custom properties set by the view           |

When adopting a shared control, remove local rules it supersedes and check global
fallback selectors against the rendered `data-slot`. For example, the Create
search field has a StyleX focus treatment and also matches the global fallback
for inputs whose slot differs from `input`. Give the component a single visible
focus treatment as part of that migration.

## Workspace screen headers

- Compose the web app's `screenHeader` in [`workspace.ts`](../../apps/web/src/workspace.ts).
  It uses the compact, transparent Crease Toolbar layout. Put the back link or
  navigation trigger, the `h1`, then view controls such as filters and sort in
  the start slot. The title truncates when space is tight, and the controls stay
  visible. Use the view controls slot for groups such as date navigation and
  view switches that can wrap below the heading. Keep DOM order aligned with
  visual order at every width.
- Use the primary navigation Create trigger for record types available in its
  menu, including on first-use empty screens. Use small rounded ghost controls
  for secondary actions, with an accessible name for each icon-only control.
  Allow 44px targets on coarse pointers.
- Reuse the web app's [`filter-menu.ts`](../../apps/web/src/filter-menu.ts)
  for the filter icon, selected count, and Clear action. Keep text feedback
  below the action row. Screen headers use native Tab order. Reserve roving
  focus for a control group that implements the full toolbar keyboard pattern
  and keeps arrow keys inside nested menus while they're in use.

## Item details

Use [detailHeader, detailProperties and detailSection](src/detail.ts) for
record pages. A header accepts a title or an editable title control and
optional actions. Supply properties in reading order as label and value
pairs. A section names a region, keeps its actions next to the heading and
can show the number of matching rows. Omit the count while loading.

In the web app, [itemDetail](../../apps/web/src/item-detail.ts) binds the
sections to one item ID. Its default mode focuses a new detail pane. Use
`embedded: true` inside an existing workspace pane to leave focus with the
surrounding screen. Use the existing `collection` for lists and tables.

The [project renderer](../../apps/web/src/project-detail.ts) passes
`collections: ["file"]` alongside the Related slot. The slot reads the
current record's links, shows a dedicated Files section with a file picker,
and places remaining items under Related. Omit `collections` for a single
Related list. A project task table uses task assignment independently of
these explicit links.

## Collection views

Use [collection](src/collection.ts) to present rows in a list or table. Supply
the records the user can see and a stable key for each one. Include the source
in that key when IDs can overlap across sources, as in
[workspace Search](../../apps/web/src/search.ts).

- Use `layout: "list"` with a `row` function returning Item props. Use
  `layout: "table"` with an accessible label and ordered columns. Each column
  supplies a key, label and cell renderer. A column with a hidden visual label
  still needs a name. The table uses the same columns for loading placeholders.
- Put the primary destination in `collectionLink` for tables. Keep interactive
  cells above the stretched link. Pass a separate `action` function to use the
  same control in the list and the trailing table cell. See
  [Files](../../apps/web/src/files-view.ts) for the row menu and
  [Tasks](../../apps/web/src/tasks-view.ts) for editable cells.
- Apply filters and sort before limiting results. Use `compare` when all rows
  are available locally. Omit it for an already ordered query. With `groupBy`,
  groups appear in the order of their first row and show the number of rows
  displayed. Keep the primary title visible as the pane narrows. Use container
  queries targeting `data-column` for secondary columns.
- Use [View options](../../apps/web/src/collection-view.ts) in the screen
  header to offer layout, sort and grouping choices. Keep these choices on
  the screen model so changing the presentation preserves the query.

## Item action menus

- Keep page content selectable by default. Use `user-select: none` on menu
  labels, headings, shortcut hints, and similar control labels where accidental
  selection interferes with interaction. Keep fields and content people may
  want to copy or translate selectable.
- Compose [ItemActionMenu](src/item-action-menu.ts) with Item. Use one menu
  model per list, pass each row's stable key to the ellipsis and context
  bindings, and resolve the selected key against the current records.
- Keep the row's primary link and its labeled ellipsis separate. The
  ellipsis is visible on devices with a coarse pointer. Right-click opens
  the same Effect UI menu at the pointer. Shift+F10 or the Menu key opens it
  at the row link. [Crease Context Menu](https://github.com/Potti1234/creaseui/blob/b11a974af28917ae6fea67cbf9ade89d8a3c464c/src/stylex/context-menu.ts) ·
  [Crease More Menu](https://creaseui.com/docs/components/more-menu)
- Put destructive actions last. Use the menu's focus return when the row
  survives. After deleting the row, move lost focus to the next row, the
  previous row, or the list's primary entry control. Focus the row's
  ellipsis when visible and its primary link otherwise.

## Dialogs and feedback

- Use the shared Dialog pattern for modal forms and Crease Command for searchable
  action choosers. Keep the required action clear. Check initial focus, Escape,
  pending operations, and focus restoration. Test the transition between Create
  and Add task and ensure nested controls get first use of Escape when appropriate.
- Put validation beside its field and keep persistent workflow errors near their
  recovery action. Use AlertDialog when a consequential action needs confirmation.
  Use the [shared feedback policy](README.md#toast-notifications) for toasts and
  announce each outcome once.

Verify the changed surface in light and dark mode, with the keyboard, and at
narrow widths. When touching StyleX build wiring, check the packaged output. The
web app compiles StyleX in Vite and Bun. A surface adopting shared components needs
to ship the generated CSS, including the extension popup when it adopts them.
