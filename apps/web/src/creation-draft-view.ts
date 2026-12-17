import { button, nativeSelect } from "@orumai/ui";
import type { HtmlBuilder } from "foldkit/html";
import { creationProblems, privateAudience } from "./creation-destination.ts";
import { type Draft, selected } from "./creation-draft.ts";
import { workspaceSourceLabel } from "./workspace.ts";

export const view = <Message>(
  draft: Draft,
  h: HtmlBuilder<Message>,
  actions: {
    workspace: (id: string) => Message;
    tag: (id: string) => Message;
    reload: Message;
  },
  busy: boolean,
) => {
  const workspace = selected(draft);
  const task = draft.kind === "task";
  const locked = draft.locked || draft.loading || busy;
  const options = draft.workspaces ?? [];
  const chooseWorkspace =
    !draft.parent &&
    !draft.projectId &&
    (!task || !draft.locked) &&
    (options.length > 1 || (!task && options.length === 1 && !workspace));
  const content = [
    draft.loading
      ? h.p([h.Role("status")], ["Loading workspaces…"])
      : chooseWorkspace
        ? nativeSelect(
            {
              label: "Workspace",
              value: workspace?.id ?? "",
              disabled: locked,
              onChange: actions.workspace,
              options: [
                ...(!workspace
                  ? [{ value: "", label: "Choose a workspace" }]
                  : []),
                ...options.map((option) => {
                  const name = workspaceSourceLabel(option, options);
                  return {
                    value: option.id,
                    label:
                      option.audience === privateAudience
                        ? name
                        : `${name} · Shared`,
                  };
                }),
              ],
            },
            h,
          )
        : h.empty,
    workspace && (!task || workspace.audience !== privateAudience)
      ? h.p(
          [h.Class("creation-audience"), h.Role("status")],
          [
            workspace.audience === privateAudience
              ? workspace.initial
                ? "Private workspace"
                : `${workspace.name} · Private`
              : `${workspace.name} is shared. Check who has access before saving.`,
          ],
        )
      : h.empty,
    draft.kind === "document" && workspace?.tags.length
      ? h.details(
          [h.Class("creation-destination-tags")],
          [
            h.summary(
              [],
              [draft.tagIds.length ? `Tags (${draft.tagIds.length})` : "Tags"],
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
    draft.error && draft.error !== creationProblems.choose
      ? h.p([h.Role("alert")], [draft.error])
      : h.empty,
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
  ].filter((node) => node !== h.empty);
  return content.length
    ? h.div([h.Class("creation-destination")], content)
    : h.empty;
};
