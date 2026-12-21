// Run with bun --no-env-file scripts/check-detail-layout.ts in the seeded
// runner session. These assertions use rendered grid and toolbar geometry.
const origin = process.env.ORUMAI_SESSION_URL;
if (!origin) throw new Error("A seeded Orumai session is required.");

const browser = (...args: string[]) => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(
    [process.execPath, "--no-env-file", "run", "oru", "browser", ...args],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (exitCode !== 0) {
    throw new Error(stdout.toString() + stderr.toString());
  }
};

const evaluate = (script: () => void) => browser("eval", `(${script})()`);
const clickLink = (within: string, label: string) => {
  const findLink = (selector: string, name: string) =>
    [...document.querySelectorAll<HTMLAnchorElement>(selector)].find(
      (link) =>
        (link.getAttribute("aria-label") ?? link.innerText.trim()) === name,
    );
  const locator = `(${findLink})(${JSON.stringify(within)}, ${JSON.stringify(label)})`;
  browser("wait", "--fn", `Boolean(${locator})`);
  browser("eval", `${locator}.click()`);
};

const checkSplitToolbar = (kind: string) => {
  browser(
    "wait",
    `.workspace-split .${kind}-detail > [data-slot="detail-toolbar"]`,
  );
  evaluate(() => {
    const workspace = document.querySelector(".workspace-split")!;
    const toolbar = workspace.querySelector<HTMLElement>(
      '[data-slot="detail-toolbar"]',
    )!;
    const pane = toolbar.parentElement!;
    const checkOffset = () => {
      const offset =
        toolbar.getBoundingClientRect().top -
        workspace.getBoundingClientRect().top;
      if (Math.abs(offset) > 1 || getComputedStyle(pane).display === "grid") {
        throw new Error(
          `${toolbar.getAttribute("aria-label")} are offset ${offset}px from the split pane top`,
        );
      }
    };
    checkOffset();
    if (getComputedStyle(toolbar).borderBottomWidth !== "0px") {
      throw new Error("The detail toolbar has a bottom border.");
    }

    const searchControls = workspace.querySelector<HTMLElement>(
      '.search-header [data-slot="toolbar-controls"]',
    );
    if (searchControls) {
      // Force the result controls onto separate lines in the same layout.
      const width = searchControls.style.width;
      searchControls.style.width = "32px";
      try {
        checkOffset();
      } finally {
        searchControls.style.width = width;
      }
    }
  });
};

browser("open", new URL("/app", origin).href);
browser("wait", ".search-workspace .workspace-list [data-slot=item] a");
evaluate(() => {
  if (!document.querySelector(".search-workspace.workspace-split")) {
    document
      .querySelector<HTMLButtonElement>(
        '.search-header button[aria-label="Show split view"]',
      )!
      .click();
  }
});
clickLink(".search-workspace .workspace-list a", "Draft the launch checklist");
checkSplitToolbar("task");

browser("open", new URL("/app/tasks", origin).href);
browser("wait", '.tasks-workspace .workspace-sidebar a[href*="/projects/"]');
evaluate(() => {
  if (!document.querySelector(".tasks-workspace.workspace-split")) {
    document
      .querySelector<HTMLButtonElement>(
        '.workspace-header button[aria-label="Show split view"]',
      )!
      .click();
  }
});
clickLink(".tasks-workspace .workspace-sidebar a", "Workspace launch");
checkSplitToolbar("project");
console.log(
  "Search task and Tasks project toolbars align with the split pane top.",
);
