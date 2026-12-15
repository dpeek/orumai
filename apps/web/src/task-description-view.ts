import { documentTypography } from "@orumai/ui";
import type { HtmlBuilder } from "foldkit/html";
import type { ItemSource } from "./item-sync-contract.ts";
import { markdownTemplate } from "./markdown-view.ts";
import { RenderTaskImages } from "./task-description-images.ts";
import { taskImageId, taskImageIds } from "./task-image-markdown.ts";
import type { Task } from "./tasks-contract.ts";
import type { Message } from "./tasks.ts";

export const taskDescriptionView = (
  task: Pick<Task, "id" | "description">,
  confirmed: {
    accountId: string;
    source?: ItemSource;
    description: string;
    version: number;
  } | null,
  h: HtmlBuilder<Message>,
) => {
  if (!task.description.trim()) return h.empty;

  const template = markdownTemplate(task.description);

  const confirmedImages = taskImageIds(confirmed?.description ?? "", task.id);
  let hasImages = false;
  for (const image of template.content.querySelectorAll("img")) {
    // Task descriptions only load images uploaded to the current task.
    const id = taskImageId(task.id, image.getAttribute("src") ?? "");
    if (!id || !confirmedImages.has(id)) {
      image.replaceWith(image.alt);
      continue;
    }
    image.removeAttribute("src");
    image.dataset.taskImage = id;
    image.loading = "lazy";
    hasImages = true;
  }
  for (const block of template.content.querySelectorAll("pre"))
    block.className = `task-description-code ${block.className}`;

  return h.div(
    [
      h.Key(
        JSON.stringify([
          task.id,
          task.description,
          confirmed?.accountId,
          confirmed?.source?.workspaceId,
          confirmed?.source?.accessRevision,
          confirmed?.description,
        ]),
      ),
      h.Class(
        `task-description-body task-description-rendered ${documentTypography.body}`,
      ),
      h.InnerHTML(template.innerHTML),
      ...(hasImages && confirmed
        ? [
            h.OnMount(
              RenderTaskImages({
                accountId: confirmed.accountId,
                ...(confirmed.source ? { source: confirmed.source } : {}),
                taskId: task.id,
                version: confirmed.version,
              }),
            ),
          ]
        : []),
    ],
    [],
  );
};
