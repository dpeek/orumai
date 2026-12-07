import { Schema } from "effect";
import { ItemId } from "./items-contract.ts";
import { TaskTitle } from "./tasks-contract.ts";

export const taskProjectsApi = "/api/task-projects";
export const repositoryUrlLimit = 2048;
export const baseBranchLimit = 255;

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

export const ProjectFields = Schema.Struct({
  name: TaskTitle,
  repositoryUrl: RepositoryUrl,
  baseBranch: BaseBranch,
});
export const Project = Schema.Struct({ id: ItemId, ...ProjectFields.fields });
export type Project = typeof Project.Type;
export const Projects = Schema.Array(Project);
