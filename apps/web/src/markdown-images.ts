import { Schema } from "effect";
import type { Image, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { toMarkdown } from "mdast-util-to-markdown";
import { gfm } from "micromark-extension-gfm";
import { ItemId } from "./items-contract.ts";

export const parseMarkdown = (markdown: string) =>
  fromMarkdown(markdown, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });

export const markdownImageId = (collection: string, url: string) => {
  const prefix = `${collection}/`;
  if (!url.startsWith(prefix)) return null;
  const id = url.slice(prefix.length);
  return Schema.is(ItemId)(id) ? id : null;
};

export const markdownImageBlock = (block: RootContent, collection: string) => {
  if (block.type !== "paragraph" || block.children.length !== 1) return null;
  const image = block.children[0];
  if (image?.type !== "image") return null;
  const id = markdownImageId(collection, image.url);
  return id ? { id, image } : null;
};

export const serializeImageBlock = (image: Image) =>
  toMarkdown({ type: "paragraph", children: [image] }).trimEnd();

export const markdownImageUrls = (
  markdown: string,
  includeReferences = true,
) => {
  const urls = new Set<string>();
  if (!markdown.includes("![")) return urls;
  const references = new Set<string>();
  const definitions = new Map<string, string>();
  const visit = (node: ReturnType<typeof parseMarkdown> | RootContent) => {
    if (node.type === "image") {
      urls.add(node.url);
    } else if (includeReferences && node.type === "imageReference") {
      references.add(node.identifier);
    } else if (
      includeReferences &&
      node.type === "definition" &&
      !definitions.has(node.identifier)
    ) {
      definitions.set(node.identifier, node.url);
    } else if ("children" in node) {
      for (const child of node.children) visit(child);
    }
  };
  visit(parseMarkdown(markdown));
  for (const reference of references) {
    const url = definitions.get(reference);
    if (url !== undefined) urls.add(url);
  }
  return urls;
};

export const markdownImageIds = (
  markdown: string,
  collection: string,
  includeReferences = false,
) => {
  const ids = new Set<string>();
  for (const url of markdownImageUrls(markdown, includeReferences)) {
    const id = markdownImageId(collection, url);
    if (id) ids.add(id);
  }
  return ids;
};

export function markdownMediaReferences(markdown: string) {
  const tree = parseMarkdown(markdown);
  type Definition = Extract<RootContent, { type: "definition" }>;
  const definitions = new Map<string, Definition>();
  const collect = (node: RootContent) => {
    if (node.type === "definition" && !definitions.has(node.identifier))
      definitions.set(node.identifier, node);
    if ("children" in node) node.children.forEach(collect);
  };
  tree.children.forEach(collect);
  const references: {
    url: string;
    label: string;
    start: number;
    end: number;
    definition: Definition["position"];
  }[] = [];
  const visit = (node: RootContent) => {
    if (
      node.type === "image" ||
      node.type === "imageReference" ||
      node.type === "link" ||
      node.type === "linkReference"
    ) {
      const definition =
        "identifier" in node ? definitions.get(node.identifier) : undefined;
      const url = "url" in node ? node.url : definition?.url;
      if (url && node.position)
        references.push({
          url,
          label:
            "children" in node
              ? node.children
                  .map((child) => ("value" in child ? child.value : ""))
                  .join("")
              : (node.alt ?? ""),
          start: node.position.start.offset!,
          end: node.position.end.offset!,
          definition: definition?.position,
        });
    }
    if ("children" in node) node.children.forEach(visit);
  };
  tree.children.forEach(visit);
  return references;
}
