import { Schema } from "effect";
import { runnerRepositoryName } from "../../apps/web/src/project-chat-contract.ts";

export const GitSha = Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/));

export function githubRepository(remote: string) {
  const repo = runnerRepositoryName(remote);
  if (!repo) throw new Error("The task runner requires a github.com origin.");
  return repo;
}
