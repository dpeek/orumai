import { createStylexBunPlugin } from "@stylexjs/unplugin/bun";
import { existsSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { stylexOptions } from "../../scripts/stylex-options.ts";

it("publishes the production stylesheet only after all StyleX modules load", async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "orumai-stylex-"));
  const css = join(tmp.path, "stylex.css");
  const navigation = new URL(
    "../../packages/ui/src/navigation.ts",
    import.meta.url,
  );
  let publishedDuringLoad: boolean | undefined;
  await Bun.build({
    entrypoints: [fileURLToPath(navigation)],
    target: "browser",
    packages: "external",
    plugins: [
      {
        name: "observe-stylesheet",
        setup(build) {
          // Navigation and its dependencies must not race to overwrite the same file.
          build.onLoad({ filter: /tokens\.stylex\.ts$/ }, () => {
            publishedDuringLoad = existsSync(css);
          });
        },
      },
      createStylexBunPlugin({
        ...stylexOptions,
        dev: false,
        bunDevCssOutput: css,
      }),
    ],
  });

  expect(publishedDuringLoad).toBe(false);
  const stylesheet = readFileSync(css, "utf8");
  expect(stylesheet).toContain("grid-template-columns: minmax(0, 1fr) auto");
  expect(stylesheet).toContain("var(--list-row-gap)");
});
