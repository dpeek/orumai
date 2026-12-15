import { button, nativeSelect } from "@orumai/ui";
import type { HtmlBuilder } from "foldkit/html";
import { creationProblems, privateAudience } from "./creation-destination.ts";
import { type Draft, selected } from "./creation-draft.ts";

export const view = <Message>(
  draft: Draft,
  h: HtmlBuilder<Message>,
  actions: {
    workspace: (id: string) => Message;
    project: (value: string) => Message;
    tag: (id: string) => Message;
    reload: Message;
  },
  busy: boolean,
) => {
  const workspace = selected(draft);
  const locked = draft.locked || draft.loading || busy;
  const project = draft.projectId
    ? `${draft.projectWorkspace}/${draft.projectId}`
    : "";
  const options = draft.parent
    ? (draft.workspaces ?? []).filter(({ id }) => id === workspace?.id)
    : (draft.workspaces ?? []);
  return h.div(
    [h.Class("creation-destination")],
    [
      nativeSelect(
        {
          label: "Workspace",
          value: workspace?.id ?? "",
          disabled: locked || !!draft.parent || !!draft.projectId,
          onChange: actions.workspace,
          options: [
            ...(!workspace
              ? [
                  {
                    value: "",
                    label: draft.loading
                      ? "Loading workspaces…"
                      : "Choose a workspace",
                  },
                ]
              : []),
            ...(draft.workspaces ?? []).map(({ id, name, audience }) => ({
              value: id,
              label: audience === privateAudience ? name : `${name} · Shared`,
            })),
          ],
        },
        h,
      ),
      workspace
        ? h.p(
            [h.Class("creation-audience"), h.Role("status")],
            [
              workspace.audience === privateAudience
                ? "Private workspace"
                : "Shared workspace. Check who has access before saving.",
            ],
          )
        : h.empty,
      draft.kind === "task" &&
      (options.some(({ projects }) => projects.length) || draft.projectId)
        ? nativeSelect(
            {
              label: "Project",
              value: project,
              disabled: locked,
              onChange: actions.project,
              options: [
                { value: "", label: "No project" },
                ...options.flatMap(({ id, name, projects }) =>
                  projects.map((entry) => ({
                    value: `${id}/${entry.id}`,
                    label:
                      options.length > 1
                        ? `${entry.name} · ${name}`
                        : entry.name,
                  })),
                ),
              ],
            },
            h,
          )
        : h.empty,
      (draft.kind === "task" || draft.kind === "document") &&
      workspace?.tags.length
        ? h.details(
            [h.Class("creation-destination-tags")],
            [
              h.summary(
                [],
                [
                  draft.tagIds.length
                    ? `Tags (${draft.tagIds.length})`
                    : "Tags",
                ],
              ),
              ...workspace.tags.map(({ id, name }) =>
                h.label(
                  [],
                  [
                    h.input([
                      h.Type("checkbox"),
                      h.Checked(draft.tagIds.includes(id)),
                      h.Disabled(busy),
                      h.OnChange(() => actions.tag(id)),
                    ]),
                    name,
                  ],
                ),
              ),
            ],
          )
        : h.empty,
      draft.parent
        ? h.p([], ["This task will be linked as a prerequisite."])
        : h.empty,
      draft.notice ? h.p([h.Role("status")], [draft.notice]) : h.empty,
      draft.error ? h.p([h.Role("alert")], [draft.error]) : h.empty,
      (draft.locked ||
        (draft.error && draft.error !== creationProblems.choose)) &&
      !draft.loading &&
      !busy
        ? button(
            {
              size: "sm",
              variant: "outline",
              onClick: actions.reload,
              children: ["Review destination"],
            },
            h,
          )
        : h.empty,
    ],
  );
};
