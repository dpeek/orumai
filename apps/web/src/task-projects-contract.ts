import { Schema } from "effect";
import { ItemId } from "./items-contract.ts";
import { TaskTitle } from "./tasks-contract.ts";

export const projectsChanged = "projects.changed";
export const taskProjectsApi = "/api/task-projects";
export const repositoryUrlLimit = 2048;
export const baseBranchLimit = 255;
export const projectDescriptionLimit = 8_000;

const RepositoryUrl = Schema.NonEmptyString.check(
  Schema.isMaxLength(repositoryUrlLimit),
  Schema.makeFilter((value) => {
    if (/[\s\p{Cc}\\?#]/u.test(value)) return false;
    if (!value.includes("://"))
      return (
        !/^(?:https?|ssh|git|[a-z]):/iu.test(value) &&
        /^(?:[\w.-]+@)?[\w.-]+:\/?[^/:][^:]*$/u.test(value)
      );
    const url = URL.parse(value);
    if (!url || !/^(?:https?|ssh|git):\/\/[^/]+\//u.test(value)) return false;
    return (
      !!url.hostname &&
      url.pathname.length > 1 &&
      !url.password &&
      (url.protocol === "ssh:" || !url.username)
    );
  }),
);

const BaseBranch = Schema.NonEmptyString.check(
  Schema.isMaxLength(baseBranchLimit),
  Schema.makeFilter(
    (value) =>
      value !== "HEAD" &&
      !value.startsWith("-") &&
      !value.endsWith(".") &&
      !value.includes("..") &&
      !value.includes("@{") &&
      !/[\s\p{Cc}~^:?*\[\\]/u.test(value) &&
      value
        .split("/")
        .every(
          (part) => part && !part.startsWith(".") && !part.endsWith(".lock"),
        ),
  ),
);

const summaryFields = {
  name: TaskTitle,
  repositoryUrl: RepositoryUrl,
  baseBranch: BaseBranch,
};
// The runner and project chat consume repository configuration only.
export const ProjectSummary = Schema.Struct({ id: ItemId, ...summaryFields });
export const ProjectFields = Schema.Struct({
  ...summaryFields,
  description: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(projectDescriptionLimit)),
  ),
});
export const ConfiguredProject = Schema.Struct({
  id: ItemId,
  ...ProjectFields.fields,
});
export const Project = Schema.Struct({
  ...ConfiguredProject.fields,
  repositoryUrl: Schema.Union([RepositoryUrl, Schema.Literal("")]),
  baseBranch: Schema.Union([BaseBranch, Schema.Literal("")]),
}).check(
  Schema.makeFilter(
    ({ repositoryUrl, baseBranch }) =>
      Boolean(repositoryUrl) === Boolean(baseBranch),
  ),
);
export type Project = typeof Project.Type;
export const Projects = Schema.Array(Project);
