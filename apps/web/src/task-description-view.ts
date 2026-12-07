import { documentTypography } from "@orumai/ui";
import type { HtmlBuilder } from "foldkit/html";
import { micromark } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";
import { RenderTaskImages } from "./task-description-images.ts";
import { taskImageId, taskImageIds } from "./task-image-markdown.ts";
import type { Task } from "./tasks-contract.ts";
import type { Message } from "./tasks.ts";

export const taskDescriptionView = (
  task: Pick<Task, "id" | "description">,
  confirmed: { accountId: string; description: string; version: number } | null,
  h: HtmlBuilder<Message>,
) => {
  if (!task.description.trim()) return h.empty;

  const template = document.createElement("template");
  template.innerHTML = micromark(task.description, {
    allowDangerousHtml: false,
    allowDangerousProtocol: false,
    extensions: [gfm()],
    htmlExtensions: [gfmHtml()],
  });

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
  // Micromark emits an empty destination for blocked URLs.
  for (const link of template.content.querySelectorAll('a[href=""]'))
    link.removeAttribute("href");

  for (const [tag, className] of Object.entries(documentTypography.heading)) {
    for (const heading of template.content.querySelectorAll(tag))
      heading.className = className;
  }
  for (const quote of template.content.querySelectorAll("blockquote"))
    quote.className = documentTypography.quote;
  for (const block of template.content.querySelectorAll("pre"))
    block.className = `task-description-code ${documentTypography.codeBlock}`;
  for (const code of template.content.querySelectorAll("code:not(pre code)"))
    code.className = documentTypography.inlineCode;

  return h.div(
    [
      h.Key(
        JSON.stringify([
          task.id,
          task.description,
          confirmed?.accountId,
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
