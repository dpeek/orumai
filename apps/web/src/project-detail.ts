import {
  button,
  buttonClassName,
  chatIconPaths,
  detailHeader,
  detailProperties,
  editIconPaths,
  outlineIcon,
} from "@orumai/ui";
import type { Html, HtmlBuilder } from "foldkit/html";
import { itemDetail, type ItemDetailInputs } from "./item-detail.ts";
import type { Project } from "./task-projects-contract.ts";
import * as Projects from "./task-projects.ts";
import { type Message, type Model, toProjectMessage } from "./tasks.ts";

export const projectDetail = (
  model: Model,
  project: Project,
  {
    related,
    tasks,
    activity,
    pane,
  }: ItemDetailInputs & {
    tasks?: Html;
    activity?: Html;
    pane?: { header: Html; dialog: Html };
  },
  h: HtmlBuilder<Message>,
) => {
  const { id, name, description, repositoryUrl, baseBranch } = project;
  const { chat, repository } = Projects.projectLinks(
    project,
    model.source?.initial === false ? null : model.accountId,
  );
  const detail = itemDetail(
    {
      id,
      kind: "project",
      ...(pane ?? { embedded: true }),
      body: {
        sections: [
          h.div(
            [h.Class("project-overview")],
            [
              detailHeader(
                {
                  title: name,
                  actions: [
                    ...(chat
                      ? [
                          h.a(
                            [
                              h.Href(chat),
                              h.DataAttribute("slot", "button"),
                              h.Class(
                                buttonClassName({
                                  variant: "outline",
                                  size: "sm",
                                }),
                              ),
                            ],
                            [outlineIcon(h, chatIconPaths), "Project chat"],
                          ),
                        ]
                      : []),
                    button(
                      {
                        variant: "ghost",
                        size: "sm",
                        dialogId: model.projects.dialog.id,
                        onClick: toProjectMessage(
                          Projects.Message.OpenedEdit({ id }),
                        ),
                        children: [
                          outlineIcon(h, editIconPaths),
                          "Edit project",
                        ],
                      },
                      h,
                    ),
                  ],
                },
                h,
              ),
              ...(description
                ? [h.p([h.Class("project-description")], [description])]
                : []),
              repositoryUrl
                ? detailProperties(
                    [
                      {
                        label: "Repository",
                        value: repository
                          ? h.a(
                              [
                                h.Href(repository),
                                h.Target("_blank"),
                                h.Rel("noreferrer"),
                              ],
                              [repository],
                            )
                          : repositoryUrl,
                      },
                      { label: "Base branch", value: h.code([], [baseBranch]) },
                    ],
                    h,
                  )
                : h.empty,
            ],
          ),
          ...(tasks ? [tasks] : []),
          ...(activity ? [activity] : []),
        ],
        related,
        collections: ["file"],
      },
    },
    h,
  );
  if (pane) return detail;
  return h.div(
    [
      h.Key(id),
      h.Class(
        tasks
          ? "project-scroll workspace-results"
          : "project-scroll project-pane",
      ),
      h.Role("group"),
      h.AriaLabel("Scrollable project details"),
      h.Tabindex(0),
    ],
    [detail],
  );
};
