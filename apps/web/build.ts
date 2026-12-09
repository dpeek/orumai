import { createStylexBunPlugin } from "@stylexjs/unplugin/bun";
import { cp, rename, rm } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stylexOptions } from "../../scripts/stylex-options.ts";

const output = new URL("./dist/", import.meta.url);
const stylexCss = new URL("stylex.css", output);
await rm(output, { recursive: true, force: true });
await cp(new URL("./public/", import.meta.url), output, { recursive: true });
const web = await Bun.build({
  entrypoints: ["index.html", "connect.html"].map((file) =>
    fileURLToPath(new URL(file, import.meta.url)),
  ),
  outdir: fileURLToPath(output),
  target: "browser",
  publicPath: "/",
  // Bun resolves root-relative HTML links against the working directory.
  // Keep these links pointed at the assets built and copied separately.
  external: [
    resolve("manifest.webmanifest"),
    resolve("apple-touch-icon.png"),
    resolve("connection-page.css"),
  ],
  minify: true,
  splitting: true,
  plugins: [
    createStylexBunPlugin({
      ...stylexOptions,
      dev: false,
      bunDevCssOutput: fileURLToPath(stylexCss),
    }),
  ],
});
// The compiler writes a separate stylesheet. Give it a content-addressed URL.
const css = await Bun.file(stylexCss).text();
const stylexFileName = `stylex-${Bun.hash(css).toString(36)}.css`;
await rename(stylexCss, new URL(stylexFileName, output));
for (const file of ["index.html", "connect.html"]) {
  const html = new URL(file, output);
  const document = await Bun.file(html).text();
  await Bun.write(
    html,
    document.replace(
      "</head>",
      `<link rel="stylesheet" href="/${stylexFileName}"></head>`,
    ),
  );
}
await Bun.build({
  entrypoints: [
    fileURLToPath(new URL("./src/connection-page.css", import.meta.url)),
  ],
  outdir: fileURLToPath(output),
  naming: "connection-page.css",
  minify: true,
  throw: true,
});

const pdfPackage = await Bun.file(
  fileURLToPath(import.meta.resolve("pdfjs-dist/package.json")),
).json();
await Bun.write(
  new URL(`pdf.worker-${pdfPackage.version}.mjs`, output),
  Bun.file(
    fileURLToPath(import.meta.resolve("pdfjs-dist/build/pdf.worker.min.mjs")),
  ),
);
await Bun.write(
  new URL("pdfjs-LICENSE.txt", output),
  Bun.file(fileURLToPath(import.meta.resolve("pdfjs-dist/LICENSE"))),
);

// The offline shell is the public app document and its content-addressed
// assets. Keeping the list in the worker ties installation to this build.
const shell = "/offline-calendar-shell.html";
const shellHtml = await Bun.file(new URL("index.html", output)).text();
await Bun.write(new URL(shell.slice(1), output), shellHtml);
const offlineAssets = [
  shell,
  `/${stylexFileName}`,
  "/manifest.webmanifest",
  "/apple-touch-icon.png",
  ...web.outputs
    .filter((artifact) => !artifact.path.endsWith(".html"))
    .map((artifact) => `/${relative(fileURLToPath(output), artifact.path)}`),
].sort();
const worker = new URL("sw.js", output);
const workerSource = await Bun.file(worker).text();
const version = Bun.hash(
  JSON.stringify([workerSource, shellHtml, offlineAssets]),
).toString(36);
await Bun.write(
  worker,
  workerSource
    .replace(
      'const offlineVersion = "dev";',
      `const offlineVersion = "${version}";`,
    )
    .replace("const calendarShell = null;", `const calendarShell = "${shell}";`)
    .replace(
      "const shellAssets = [];",
      `const shellAssets = ${JSON.stringify(offlineAssets)};`,
    ),
);
