export type ProjectConfig = {
  /** Files and directories for format and lint, relative to the project root. */
  files?: readonly string[];
  /** Use explicit package.json scripts in place of the built-in checks. */
  scripts?: Partial<Record<"check" | "lint" | "test", string>>;
  /** Additional read-only package.json scripts, in execution order. */
  verify?: { prepend?: readonly string[]; append?: readonly string[] };
};

export const defineConfig = (config: ProjectConfig) => config;
