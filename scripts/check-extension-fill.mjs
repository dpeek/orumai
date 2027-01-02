// Build @orumai/extension first. Use a recent Chrome for Testing or Chromium
// with CDP Extensions.triggerAction (tested with Chrome for Testing 159).
// ORUMAI_CHROME=/path/to/chrome bun --no-env-file --install=fallback scripts/check-extension-fill.mjs [popup.png]
import { strict as assert } from "node:assert";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright@1.57.0";
import { defaultServerUrl } from "@orumai/core";
import {
  currentExtensionPath,
  extensionId,
  extensionScopeHeader,
} from "@orumai/core/extension-auth";
import { createTotp } from "@orumai/core/totp";
import { extensionVaultFillPath, vaultKdfIterations } from "@orumai/core/vault";
import {
  createVaultSetup,
  encryptNewItem,
  encryptVaultText,
  encryptWebsite,
  unlockVault,
} from "@orumai/core/vault-crypto";

const executablePath = process.env.ORUMAI_CHROME;
if (!executablePath)
  throw new Error("Set ORUMAI_CHROME to Chrome for Testing or Chromium.");
const origin = "https://login.orumai.test";
const username = "alice@example.test";
const password = crypto.randomUUID();
const master = crypto.randomUUID();
const connection = {
  id: crypto.randomUUID(),
  secret: "one_ext_" + "x".repeat(43),
  approvalTab: 1,
  pendingUntil: 0,
};
const seed = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const generator = await createTotp(seed);
const { keyId, kdfSalt, wrappedKey } = await createVaultSetup(master, username);
const params = {
  keyId,
  kdfSalt,
  wrappedKey,
  kdfIterations: vaultKdfIterations,
};
const vault = await unlockVault(master, params);
const login = {
  id: crypto.randomUUID(),
  revision: 1,
  requiresMasterPassword: false,
  ...(await encryptNewItem(vault, async (key) => ({
    name: await encryptVaultText("Example login", key),
    username: await encryptVaultText(username, key),
    password: await encryptVaultText(password, key),
    totp: await encryptVaultText(seed, key),
    uris: [await encryptWebsite(origin, key)],
  }))),
};

const loginFields = `
  <input name="email" autocomplete="username" type="email">
  <input name="password" autocomplete="current-password" type="password">`;
const pages = new Map([
  ["/login", loginFields],
  [
    "/code",
    '<input name="code" autocomplete="one-time-code" inputmode="numeric">',
  ],
  ["/signup", loginFields.replace("current-password", "new-password")],
  ["/outside", loginFields],
  [
    "/alternate",
    loginFields + '<button formaction="https://other.test">Other</button>',
  ],
  [
    "/ambiguous",
    loginFields +
      '<input type="password" name="confirm" style="position:absolute;top:300vh">',
  ],
  ["/hidden", '<input type="password" name="password" style="opacity:0">'],
  [
    "/offscreen",
    '<input type="password" name="password" style="position:absolute;left:-200px">',
  ],
  ["/frame", '<iframe srcdoc="<input type=password>"></iframe>'],
  [
    "/disabled",
    loginFields.replace('type="password"', 'type="password" disabled'),
  ],
  ["/card", '<input type="password" autocomplete="cc-csc">'],
  ["/username", '<input name="email" autocomplete="username">'],
  [
    "/password",
    '<input name="password" type="password" autocomplete="current-password">',
  ],
]);

const directory = await mkdtemp(join(tmpdir(), "orumai-extension-"));
let context;
let step = "checking the built manifest (rebuild @orumai/extension first)";
try {
  const extension = join(directory, "extension");
  await cp("apps/extension/dist", extension, { recursive: true });
  const manifestPath = join(extension, "manifest.json");
  const manifest = await Bun.file(manifestPath).json();
  assert.deepEqual(manifest.host_permissions, [defaultServerUrl + "/*"]);
  assert(manifest.permissions.includes("activeTab"));
  assert(manifest.permissions.includes("scripting"));

  step = "starting Chrome";
  context = await chromium.launchPersistentContext("", {
    executablePath,
    channel: "chromium",
    headless: true,
    args: [
      "--host-resolver-rules=MAP * ~NOTFOUND",
      "--no-proxy-server",
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
    ],
  });
  context.setDefaultTimeout(8000);
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent("serviceworker"));
  assert.equal(worker.url(), `chrome-extension://${extensionId}/background.js`);

  // Only synthetic responses are available. No server, account or TLS exception.
  let submitted = false;
  await context.route(/^https?:/, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      request.method() === "GET" &&
      url.origin === defaultServerUrl &&
      request.headers().authorization === `Bearer ${connection.secret}`
    ) {
      if (url.pathname === currentExtensionPath)
        return route.fulfill({
          status: 204,
          headers: { [extensionScopeHeader]: "links-vault-and-codes" },
        });
      if (url.pathname + url.search === extensionVaultFillPath)
        return route.fulfill({ json: { ...params, logins: [login] } });
    }
    if (url.origin === origin && pages.has(url.pathname))
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html>
          <form method="post" action="${url.pathname === "/outside" ? "https://other.test" : ""}/submitted">
            ${pages.get(url.pathname)}
            <button>Continue</button>
          </form>
          <script>
            const form = document.querySelector('form');
            form.oninput = event => event.target.dataset.changed = 'true';
            form.onsubmit = event => {
              event.preventDefault();
              form.dataset.submitted = 'true';
            };
          </script>`,
      });
    if (url.pathname === "/submitted") submitted = true;
    return route.abort();
  });

  const [site] = context.pages();
  await site.goto(origin + "/login");
  step =
    "checking activeTab access through Chrome’s toolbar (use Chrome for Testing 159+)";
  const activeUrl = () =>
    worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });
      return tab.url;
    });
  assert.equal(await activeUrl(), undefined);
  const session = await context.browser().newBrowserCDPSession();
  const { targetInfos } = await session.send("Target.getTargets", {
    filter: [{ type: "tab" }],
  });
  const tab = targetInfos.find((target) => target.url === site.url());
  await session.send("Extensions.triggerAction", {
    id: extensionId,
    targetId: tab.targetId,
  });
  assert.equal(await activeUrl(), site.url());

  // Playwright does not expose the toolbar popup as an ordinary Page. Load
  // the same popup in an inactive tab while Chrome's real grant is in force.
  step = "opening the extension popup";
  await worker.evaluate(
    (extensionConnection) => chrome.storage.local.set({ extensionConnection }),
    connection,
  );
  const [popup] = await Promise.all([
    context.waitForEvent("page"),
    worker.evaluate(() =>
      chrome.tabs.create({
        active: false,
        url: chrome.runtime.getURL("popup.html"),
      }),
    ),
  ]);
  const click = async (name) => {
    const button = popup.getByRole("button", { name, exact: true });
    await button.click();
    await popup.locator("#vault-root:not([aria-busy])").waitFor();
  };
  const check = async (values) => {
    const ok = await site.evaluate((expected) => {
      const form = document.querySelector("form");
      return (
        !form.dataset.submitted &&
        Object.keys(expected).every((name) => form.elements.namedItem(name)) &&
        [...form.querySelectorAll("input")].every(
          (input) =>
            input.value === (expected[input.name] ?? "") &&
            !!input.dataset.changed === Object.hasOwn(expected, input.name),
        )
      );
    }, values);
    assert(ok && !submitted, "Unexpected values, input events or submission");
  };
  const fill = () => click("Fill Example login");

  step = "unlocking the synthetic vault";
  await popup.getByLabel("Vault master password").fill(master);
  await click("Unlock vault");
  await popup
    .getByRole("button", { name: "Copy password for Example login" })
    .waitFor();
  await check({});
  if (process.argv[2])
    await popup.locator("main").screenshot({ path: process.argv[2] });
  await site.bringToFront();
  step = "filling the login";
  await fill();
  await check({ email: username, password });

  step = "filling a verification code";
  await site.goto(origin + "/code");
  await popup.reload();
  const before = Date.now();
  await fill();
  const code = await site.locator("[name=code]").inputValue();
  assert(
    code === (await generator.codeAt(before)) ||
      code === (await generator.codeAt(Date.now())),
  );
  await check({ code });

  for (const [path, expected] of [
    ["/username", { email: username }],
    ["/password", { password }],
  ]) {
    step = `filling only the requested field at ${path}`;
    await site.goto(origin + path);
    await popup.reload();
    await fill();
    await check(expected);
  }

  for (const path of [
    "/signup",
    "/outside",
    "/alternate",
    "/ambiguous",
    "/hidden",
    "/offscreen",
    "/frame",
    "/disabled",
    "/card",
  ]) {
    step = `rejecting the unsafe form at ${path}`;
    await site.goto(origin + path);
    await popup.reload();
    await fill();
    await popup.locator('#vault-root [role="alert"]').waitFor();
    await check({});
  }

  step = "stopping if a username event changes the password field";
  await site.goto(origin + "/login");
  await popup.reload();
  await site.locator("[name=email]").evaluate((el) => {
    el.oninput = () =>
      (el.form.querySelector("input[type=password]").autocomplete =
        "new-password");
  });
  await fill();
  await check({ email: username });
  await popup.locator('#vault-root [role="alert"]').waitFor();

  step = "rejecting a stale vault revision";
  await site.reload();
  await popup.reload();
  await popup.getByRole("button", { name: "Fill Example login" }).waitFor();
  login.revision++;
  await fill();
  await popup.locator('#vault-root [role="alert"]').waitFor();
  await check({});

  step = "keeping a legacy login copy-only";
  const website = login.uris[0];
  login.uris = [{ uri: website.uri }];
  await popup.reload();
  await popup
    .getByRole("button", { name: "Copy password for Example login" })
    .waitFor();
  assert.equal(
    await popup.getByRole("button", { name: "Fill Example login" }).count(),
    0,
  );
  login.uris = [website];

  login.requiresMasterPassword = true;
  for (const change of ["new input", "new document"]) {
    step = `rejecting a ${change} during confirmation`;
    await popup.reload();
    await fill();
    await popup.getByLabel("Vault master password").waitFor();
    if (change === "new document") await site.reload();
    else
      await site
        .locator("[name=password]")
        .evaluate((el) => el.replaceWith(el.cloneNode()));
    await popup.getByLabel("Vault master password").fill(master);
    await click("Fill login");
    await popup.locator('#vault-root [role="alert"]').waitFor();
    await check({});
  }

  step = "confirming a protected login";
  await site.goto(origin + "/login");
  await popup.reload();
  await fill();
  await popup.getByLabel("Vault master password").waitFor();
  await check({});
  await popup.getByLabel("Vault master password").fill(master);
  await click("Fill login");
  await check({ email: username, password });
  await click("Lock vault");
  await popup.getByRole("button", { name: "Unlock vault" }).waitFor();
  console.log(
    "PASS Login, verification code, sign-up and cross-origin rejection, reprompt and lock. No form was submitted.",
  );
} catch {
  // Keep Playwright call logs, fixture secrets and field values out of output.
  throw new Error(`Extension check failed while ${step}.`);
} finally {
  await context?.close();
  await rm(directory, { recursive: true, force: true });
}
