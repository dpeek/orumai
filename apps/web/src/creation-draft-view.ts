import { Html as BrowserHtml } from "effect/ui/html";
import { button, nativeSelect } from "@orumai/ui";
import { creationProblems, privateAudience } from "./creation-destination.ts";
import { type Draft, selected } from "./creation-draft.ts";
import { workspaceSourceLabel } from "./workspace.ts";

type HtmlBuilder<Message> = BrowserHtml.H<Message>;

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
      ? h.p.attr("role", "status").children(["Loading workspaces…"])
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
        : null,
    workspace && (!task || workspace.audience !== privateAudience)
      ? h.p
          .class("creation-audience")
          .attr("role", "status")
          .children([
            workspace.audience === privateAudience
              ? workspace.initial
                ? "Private workspace"
                : `${workspace.name} · Private`
              : `${workspace.name} is shared. Check who has access before saving.`,
          ])
      : null,
    draft.kind === "document" && workspace?.tags.length
      ? h.details.class("creation-destination-tags").children([
          h.summary.children([
            draft.tagIds.length ? `Tags (${draft.tagIds.length})` : "Tags",
          ]),
          ...workspace.tags.map(({ id, name }) =>
            h.label.children([
              h.input
                .attr("type", "checkbox")
                .checked(draft.tagIds.includes(id))
                .attr("disabled", busy ? "" : undefined)
                .on("change", () => actions.tag(id)),
              name,
            ]),
          ),
        ])
      : null,
    draft.parent
      ? h.p.children(["This task will be linked as a prerequisite."])
      : null,
    draft.notice ? h.p.attr("role", "status").children([draft.notice]) : null,
    draft.error && draft.error !== creationProblems.choose
      ? h.p.attr("role", "alert").children([draft.error])
      : null,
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
      : null,
  ].filter((node) => node !== null);
  return content.length
    ? h.div.class("creation-destination").children(content)
    : null;
};
