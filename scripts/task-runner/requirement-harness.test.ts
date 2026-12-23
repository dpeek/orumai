import { expect, it, vi } from "@effect/vitest";
import {
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  requirementCheckIds,
  requirementChecks,
} from "../../apps/web/src/requirement-checks.ts";
import * as preview from "./preview-git.ts";
import { requirementCheckPattern } from "./requirement-checks.ts";
import { runRequirementHarness } from "./requirement-harness.ts";
import * as workflow from "./workflow.ts";

const file = requirementChecks["planning-pause"].file;
const source =
  "\n\n" +
  requirementCheckIds
    .map(
      (id) =>
        `it("${requirementChecks[id].title}", async () => {\n  expect(true).toBe(true);\n});`,
    )
    .join("\n");
const commit = "a".repeat(40);

it.each([true, false])(
  "isolates setup and checks, preserving unavailable spans (setup succeeds: %s)",
  async (installed) => {
    const directory = await mkdtemp(
      join(await realpath(tmpdir()), "oru-harness-"),
    );
    const checkout = join(directory, "checkout");
    const bunCache = join(directory, "cache");
    const signal = new AbortController().signal;
    const options = { directory, checkout, commit, bunCache, signal };
    const snapshot = vi
      .spyOn(preview, "checkoutPreview")
      .mockImplementation(async (_, repo) => {
        const path = join(repo, file);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, source);
      });
    const which = vi.spyOn(Bun, "which").mockReturnValue(process.execPath);
    const capture = vi
      .spyOn(workflow, "captureCommand")
      .mockImplementation(async (args) => ({
        stdout: args.includes("--print") ? process.execPath : "",
        stderr: "",
        exitCode: args.includes("install") && !installed ? 1 : 0,
      }));
    try {
      await mkdir(bunCache);
      expect(
        await runRequirementHarness({ ...options, commit: "HEAD" }),
      ).toEqual([]);
      expect(
        await runRequirementHarness({
          ...options,
          signal: AbortSignal.abort(),
        }),
      ).toEqual([]);
      expect(snapshot).not.toHaveBeenCalled();
      const checks = await runRequirementHarness(options);
      expect(checks.map((check) => check.result)).toEqual(
        requirementCheckIds.map(() => "unavailable"),
      );
      expect(checks[0]?.firstLine).toBe(3);
      const repo = snapshot.mock.calls[0]![1];
      expect(repo).not.toBe(checkout);
      expect(snapshot).toHaveBeenCalledWith(
        checkout,
        repo,
        commit,
        false,
        expect.any(AbortSignal),
      );
      expect(capture).toHaveBeenCalledTimes(installed ? 3 : 2);
      for (const [args, cwd, deadline, env] of capture.mock.calls.slice(1)) {
        expect(args.slice(0, 2)).toEqual(["codex", "sandbox"]);
        expect(args).toContain(
          "permissions.orumai-runner.network.enabled=false",
        );
        expect(args.join(" ")).toContain('":minimal"="read"');
        expect(deadline).not.toBe(signal);
        expect(env?.CODEX_HOME).toBe(join(cwd, "codex"));
        expect(env?.HOME).toBe(join(cwd, "home"));
        expect(env).not.toHaveProperty("SSH_AUTH_SOCK");
        expect(env).not.toHaveProperty("OPENAI_API_KEY");
      }
      const [setup] = capture.mock.calls[1]!;
      expect(setup).toEqual(
        expect.arrayContaining([
          "install",
          "--offline",
          "--ignore-scripts",
          "--frozen-lockfile",
        ]),
      );
      expect(setup.join(" ")).toContain(JSON.stringify(bunCache) + '="read"');
      if (installed) {
        const [test, cwd] = capture.mock.calls[2]!;
        expect(cwd).not.toBe(capture.mock.calls[1]![1]);
        expect(test).toEqual(
          expect.arrayContaining([
            file,
            "--includeTaskLocation",
            "--reporter=json",
            requirementCheckPattern,
          ]),
        );
        expect(test.join(" ")).toContain(JSON.stringify(repo) + '="read"');
        expect(test.join(" ")).not.toContain(bunCache);
      }
      expect(await readdir(directory)).toEqual(["cache"]);
    } finally {
      capture.mockRestore();
      which.mockRestore();
      snapshot.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
