import { expect, it } from "@effect/vitest";
import { projectsFromItems } from "./item-projects.ts";
import type { ItemIndex } from "./item-sync-contract.ts";
import { projectDescriptionLimit } from "./task-projects-contract.ts";

const row = (n: number, createdAt: number) => ({
  kind: "project" as const,
  id: `00000000-0000-4000-8000-00000000000${n}`,
  title: `Project ${n}`,
  updatedAt: 100 - n,
  tagIds: [],
  project: {
    createdAt,
    description: n === 2 ? "" : "Release\nchecklist",
    repositoryUrl: "https://example.org/team/app",
    baseBranch: "main",
  },
});
const first = row(2, 1);
const second = row(3, 1);
const last = row(1, 5);
const source: ItemIndex = {
  version: 9,
  items: [last, second, first],
  relations: [],
  projectsComplete: true,
};

it("orders a complete project collection like the project API, including empty descriptions", () => {
  const projects = projectsFromItems(source);
  expect(projects).toEqual(
    [first, second, last].map(({ id, title, project }) => ({
      id,
      name: title,
      repositoryUrl: project.repositoryUrl,
      baseBranch: project.baseBranch,
      ...(project.description ? { description: project.description } : {}),
    })),
  );
  expect(projectsFromItems(source)).toBe(projects);
  expect(projectsFromItems({ ...source, items: [] })).toEqual([]);
});

it("distinguishes missing project details or a coverage gap from a confirmed empty list", () => {
  const { project, ...summary } = first;
  expect(projectsFromItems(null)).toBeNull();
  expect(
    projectsFromItems({ version: 0, items: [], relations: [] }),
  ).toBeNull();
  expect(projectsFromItems({ ...source, projectsComplete: false })).toBeNull();
  for (const items of [
    [summary],
    [first, first],
    [
      {
        ...first,
        project: {
          ...project,
          repositoryUrl: "https://user:secret@example.org/app",
        },
      },
    ],
    [
      {
        ...first,
        project: {
          ...project,
          description: "x".repeat(projectDescriptionLimit + 1),
        },
      },
    ],
  ]) {
    expect(projectsFromItems({ ...source, items })).toBeNull();
  }
});
