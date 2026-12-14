import { Schema } from "effect";
import type { ItemIndex } from "./item-sync-contract.ts";
import { compareBinary } from "./replica-records.ts";
import { Project } from "./task-projects-contract.ts";

const collections = new WeakMap<ItemIndex, readonly Project[] | null>();
const validProject = Schema.is(Project);

const projectList = (index: ItemIndex) => {
  const projects: Array<{ createdAt: number; project: Project }> = [];
  const seen = new Set<string>();
  for (const { kind, id, title, project } of index.items) {
    if (kind !== "project") continue;
    if (!project || seen.has(id) || !Number.isSafeInteger(project.createdAt))
      return null;
    const { createdAt, repositoryUrl, baseBranch, description } = project;
    const value = { id, name: title, repositoryUrl, baseBranch, description };
    if (typeof description !== "string" || !validProject(value)) return null;
    seen.add(id);
    projects.push({
      createdAt,
      project: description
        ? value
        : { id, name: title, repositoryUrl, baseBranch },
    });
  }
  return projects
    .sort(
      (a, b) =>
        a.createdAt - b.createdAt || compareBinary(a.project.id, b.project.id),
    )
    .map(({ project }) => project);
};

export const projectsFromItems = (
  index: ItemIndex | null,
): readonly Project[] | null => {
  if (index?.projectsComplete !== true) return null;
  const cached = collections.get(index);
  if (cached !== undefined) return cached;
  const result = projectList(index);
  collections.set(index, result);
  return result;
};
