import { documentTypography } from "@orumai/ui";
import { micromark } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";

export const markdownTemplate = (markdown: string) => {
  const template = document.createElement("template");
  template.innerHTML = micromark(markdown, {
    allowDangerousHtml: false,
    allowDangerousProtocol: false,
    extensions: [gfm()],
    htmlExtensions: [gfmHtml()],
  });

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
    block.className = documentTypography.codeBlock;
  for (const code of template.content.querySelectorAll("code:not(pre code)"))
    code.className = documentTypography.inlineCode;
  return template;
};
