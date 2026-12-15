export type ProjectConfig = {
  /** Files and directories for format and lint, relative to the project root. */
  files?: readonly string[];
  /** Use explicit package.json scripts in place of the built-in checks. */
  scripts?: Partial<Record<"check" | "lint" | "test", string>>;
  /** Additional read-only package.json scripts, in execution order. */
  verify?: { prepend?: readonly string[]; append?: readonly string[] };
  /** Preview defaults. Keep credentials and Cloudflare profiles outside Git. */
  preview?: {
    origin?: string;
    allow?: readonly string[];
    target?: string;
    assets?: string;
    entry?: string;
  };
  /** Select a Void app relative to the project root, or disable discovery. */
  void?: { app: string } | false;
};

export const defineConfig = (config: ProjectConfig) => config;
