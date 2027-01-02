import { defaultServerUrl, vaultPath } from "@orumai/core";
import { digestSecret } from "@orumai/core/extension-auth";
import {
  extensionVaultFillPath,
  type ExtensionVaultLogin,
  ExtensionVaultSnapshot,
} from "@orumai/core/vault";
import {
  decodeVaultSessionKey,
  decryptVaultText,
  encodeVaultSessionKey,
  unlockVault,
  type VaultKey,
} from "@orumai/core/vault-crypto";
import { createAlert } from "@orumai/ui/alert";
import { buttonClassName } from "@orumai/ui/button";
import { createField, inputClassName } from "@orumai/ui/field";
import { Schema } from "effect";
import {
  clearConnection,
  clearVaultAccess,
  readConnection,
  serverRequest,
  withVaultAccess,
} from "./access.ts";
import {
  fillForm,
  inspectForm,
  type FillTarget,
  type Page,
} from "./vault-fill.ts";
import { httpsPage, matchingKey } from "./vault-matching.ts";
import { fillValues } from "./vault-values.ts";
import {
  readVaultSession,
  requestVaultLock,
  watchVaultSession,
  writeVaultSession,
} from "./vault-session.ts";

const decodeSnapshot = Schema.decodeUnknownSync(ExtensionVaultSnapshot);

type LoginRequest = {
  id: string;
  action: "username" | "password" | "fill";
  target?: FillTarget;
};
type Match = {
  item: ExtensionVaultLogin;
  title: string;
  username: string | null;
  canFill: boolean;
};

type State =
  | {
      status: "checking" | "locked" | "uninitialized";
    }
  | {
      status: "unlocked";
      sessionId: string;
      page: Page | null;
      matches: readonly Match[];
    };

const element = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
};

const action = (label: string, click?: () => void, secondary = false) => {
  const button = element("button", label);
  button.type = click ? "button" : "submit";
  button.dataset.slot = "button";
  button.className = buttonClassName({
    variant: secondary ? "outline" : "primary",
    size: "sm",
  });
  if (click) button.addEventListener("click", click);
  return button;
};

const currentPage = async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = httpsPage(tab?.url);
  return tab?.id !== undefined && url ? { id: tab.id, url } : null;
};

const samePage = (
  a: Awaited<ReturnType<typeof currentPage>>,
  b: Awaited<ReturnType<typeof currentPage>>,
) => a?.id === b?.id && a?.url.href === b?.url.href;

async function findMatches(
  snapshot: ExtensionVaultSnapshot,
  key: VaultKey,
  page: URL,
) {
  const matches = await Promise.allSettled(
    snapshot.logins.map(async (item): Promise<Match | null> => {
      if (!item.username && !item.password && !item.totp) return null;
      const match = await matchingKey(item, key, page);
      if (!match || (!match.canFill && !item.username && !item.password))
        return null;
      const { itemKey, canFill } = match;
      return {
        item,
        canFill,
        title: (await decryptVaultText(item.name, itemKey)) || "Untitled login",
        username:
          item.requiresMasterPassword || item.username === null
            ? null
            : await decryptVaultText(item.username, itemKey),
      };
    }),
  );
  return {
    matches: matches
      .flatMap((result) =>
        result.status === "fulfilled" && result.value ? [result.value] : [],
      )
      .sort((a, b) => a.title.localeCompare(b.title)),
    incomplete: matches.some(({ status }) => status === "rejected"),
  };
}

export function mountVaultPopup(root: HTMLElement, onLostAccess: () => void) {
  const controller = new AbortController();
  const { signal } = controller;
  let state: State = { status: "checking" };
  let prompt: LoginRequest | undefined;
  let busy = false;
  let lockedDuringWork = false;
  let notice = "";
  let error = "";

  const reset = (status: "locked" | "uninitialized" = "locked") => {
    state = { status };
    prompt = undefined;
    notice = "";
    error = "";
  };

  const lock = () => {
    lockedDuringWork = busy;
    const locking = requestVaultLock();
    reset();
    render();
    void locking.catch(() => {
      if (signal.aborted) return;
      error = "Could not lock the vault. Try again.";
      render();
    });
  };

  const stopWatching = watchVaultSession((id) => {
    if (state.status === "unlocked" && state.sessionId === id) {
      reset();
      render();
    }
  });

  const unmount = () => {
    if (signal.aborted) return;
    controller.abort();
    stopWatching();
    reset();
    root.replaceChildren();
  };
  window.addEventListener("pagehide", unmount, { once: true, signal });

  const checkPopup = () => {
    signal.throwIfAborted();
    if (lockedDuringWork) throw new DOMException("Vault locked", "AbortError");
  };

  const run = async (work: () => Promise<void>, failure: string) => {
    if (busy || signal.aborted) return;
    busy = true;
    lockedDuringWork = false;
    error = "";
    notice = "";
    root
      .querySelectorAll<HTMLButtonElement>("button:not([data-lock-vault])")
      .forEach((button) => {
        button.disabled = true;
      });
    root.querySelectorAll("input").forEach((input) => {
      input.readOnly = true;
    });
    root.setAttribute("aria-busy", "true");
    try {
      await work();
    } catch {
      if (!lockedDuringWork) error = failure;
    } finally {
      busy = false;
      if (!signal.aborted) {
        if (state.status === "checking") state = { status: "locked" };
        render();
        if (prompt || (state.status === "locked" && error))
          root.querySelector("input")?.focus();
      }
    }
  };

  const readSnapshot = async (sessionId: string | null) => {
    const connection = await readConnection();
    const response =
      connection &&
      (await serverRequest(
        extensionVaultFillPath,
        connection.secret,
        {},
        signal,
      ));
    signal.throwIfAborted();
    if (!connection || response?.status === 401) {
      if (connection) await clearConnection(connection);
      else await clearVaultAccess();
      if (await readConnection()) return null;
      signal.throwIfAborted();
      reset();
      onLostAccess();
      return null;
    }
    if (response?.status === 404) {
      await withVaultAccess(sessionId, connection, async () => {
        await writeVaultSession(null);
        checkPopup();
        reset("uninitialized");
      });
      return null;
    }
    if (!response?.ok) throw new Error("Could not read vault");
    const snapshot = decodeSnapshot(await response.json());
    const binding = await digestSecret(
      JSON.stringify([
        connection.id,
        connection.secret,
        snapshot.keyId,
        snapshot.wrappedKey,
        snapshot.kdfSalt,
        snapshot.kdfIterations,
      ]),
    );
    return { connection, binding, snapshot };
  };

  type Access = NonNullable<Awaited<ReturnType<typeof readSnapshot>>>;
  const invalidate = (id: string | null, access: Access) =>
    withVaultAccess(id, access.connection, async () => {
      await writeVaultSession(null);
      checkPopup();
      reset();
      error = "Your vault changed. Unlock it again.";
    });

  const tabMatches = async (access: Access, key: VaultKey) => {
    const page = await currentPage();
    return {
      page,
      ...(page
        ? await findMatches(access.snapshot, key, page.url)
        : { matches: [], incomplete: false }),
    };
  };

  const showMatches = async (
    sessionId: string,
    { page, matches, incomplete }: Awaited<ReturnType<typeof tabMatches>>,
  ) => {
    const current = await currentPage();
    checkPopup();
    state = {
      status: "unlocked",
      sessionId,
      page,
      matches: samePage(page, current) ? matches : [],
    };
    if (incomplete) error = "Some vault logins could not be read.";
  };

  const restore = () =>
    run(async () => {
      const { id, unlock } = await readVaultSession();
      if (id === null || !unlock) return;
      const access = await readSnapshot(id);
      if (!access) return;
      if (unlock.binding !== access.binding) {
        await invalidate(id, access);
        return;
      }
      const results = await tabMatches(
        access,
        await decodeVaultSessionKey(unlock.key),
      );
      await withVaultAccess(id, access.connection, () =>
        showMatches(id, results),
      );
    }, "Could not load your vault. Try again.");

  const unlock = (password: string) =>
    run(async () => {
      const { id } = await readVaultSession();
      const access = await readSnapshot(id);
      if (!access) return;
      let key: string;
      try {
        key = await encodeVaultSessionKey(password, access.snapshot);
      } catch {
        error = "Check your vault master password and try again.";
        return;
      }
      const latest = await readSnapshot(id);
      if (!latest) return;
      if (access.binding !== latest.binding) {
        await invalidate(id, latest);
        return;
      }
      const results = await tabMatches(
        latest,
        await decodeVaultSessionKey(key),
      );
      await withVaultAccess(id, latest.connection, async () => {
        checkPopup();
        const sessionId = await writeVaultSession({
          binding: latest.binding,
          key,
        });
        await showMatches(sessionId, results);
      });
    }, "Could not load your vault. Try again.");

  const useLogin = (request: LoginRequest, password?: string) =>
    run(
      async () => {
        if (state.status !== "unlocked") return;
        const { id, action } = request;
        const { sessionId, matches, page } = state;
        const changedTab = () => {
          state = { status: "unlocked", sessionId, page: null, matches: [] };
          prompt = undefined;
          error = "The active tab changed. Reopen Orumai to see its matches.";
        };
        const current = await currentPage();
        checkPopup();
        if (!page || !samePage(page, current)) return changedTab();
        let target = request.target;
        if (action === "fill" && !target) {
          const form = await inspectForm(page);
          checkPopup();
          if (!form) {
            error =
              "Couldn’t identify a single sign-in or code field. Check that the form is visible.";
            return;
          }
          target = form;
        }
        const { id: storedId, unlock } = await readVaultSession();
        if (storedId !== sessionId || !unlock) {
          reset();
          return;
        }
        let access = await readSnapshot(sessionId);
        if (!access) return;
        if (unlock.binding !== access.binding) {
          await invalidate(sessionId, access);
          return;
        }
        if (password !== undefined) {
          try {
            await unlockVault(password, access.snapshot);
          } catch {
            error = "Check your vault master password and try again.";
            return;
          }
          const latest = await readSnapshot(sessionId);
          if (!latest) return;
          if (unlock.binding !== latest.binding) {
            await invalidate(sessionId, latest);
            return;
          }
          access = latest;
        }
        const connection = access.connection;
        const key = await decodeVaultSessionKey(unlock.key);
        const listed = matches.find(({ item }) => item.id === id)?.item;
        const item = access.snapshot.logins.find((item) => item.id === id);
        const match =
          listed && item && item.revision === listed.revision
            ? await matchingKey(item, key, page.url)
            : null;
        const copyValue = action !== "fill" && item?.[action];
        if (
          !item ||
          !match ||
          (action === "fill" ? !match.canFill : !copyValue)
        ) {
          const results = await tabMatches(access, key);
          await withVaultAccess(sessionId, connection, async () => {
            prompt = undefined;
            await showMatches(sessionId, results);
            error = "This login changed or no longer matches this tab.";
          });
          return;
        }
        const needsPassword =
          item.requiresMasterPassword && password === undefined;
        checkPopup();
        const value = needsPassword
          ? null
          : copyValue
            ? await decryptVaultText(copyValue, match.itemKey)
            : target && (await fillValues(target.kind, item, match.itemKey));
        await withVaultAccess(sessionId, connection, async () => {
          const latestPage = await currentPage();
          checkPopup();
          if (!samePage(page, latestPage)) return changedTab();
          if (needsPassword) {
            prompt = { id, action, target };
            return;
          }
          prompt = undefined;
          if (typeof value === "string") {
            await navigator.clipboard.writeText(value);
            notice =
              action === "username" ? "Username copied." : "Password copied.";
            return;
          }
          if (!value || !target) {
            error =
              target?.kind === "code"
                ? "No usable code. Check the login’s setup key and reconnect the extension if you haven’t approved code access."
                : "This login has no saved value for that field.";
          } else {
            const filled = await fillForm(page, target, value);
            checkPopup();
            if (filled)
              notice =
                target.kind === "code"
                  ? "Verification code filled."
                  : "Login filled.";
            else
              error = "Couldn’t fill the form. Check the fields and try again.";
          }
        });
      },
      request.action === "fill"
        ? "Couldn’t fill this page. Reopen Orumai and try again."
        : `Could not copy the ${request.action}. Try again.`,
    );

  const passwordForm = (label: string, submit: (password: string) => void) => {
    const form = element("form");
    form.className = "vault-password";
    form.method = "post";
    const input = element("input");
    input.type = "password";
    input.id = "vault-master-password";
    input.autocomplete = "off";
    input.required = true;
    input.dataset.slot = "input";
    input.className = inputClassName;
    form.append(
      createField({
        label: "Vault master password",
        content: input,
        control: input,
      }),
      action(label),
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (busy) return;
      const password = input.value;
      form.reset();
      submit(password);
    });
    return form;
  };

  const loginRow = ({ item, title, username, canFill }: Match) => {
    const row = element("li");
    row.className = "vault-login";
    const actions = element("div");
    actions.className = "vault-login-actions";
    if (canFill) {
      const fill = action(
        "Fill",
        () => void useLogin({ id: item.id, action: "fill" }),
      );
      fill.setAttribute("aria-label", `Fill ${title}`);
      actions.append(fill);
    }
    for (const field of ["username", "password"] as const) {
      if (item[field] === null) continue;
      const button = action(
        `Copy ${field}`,
        () => {
          void useLogin({ id: item.id, action: field });
        },
        true,
      );
      button.setAttribute("aria-label", `Copy ${field} for ${title}`);
      actions.append(button);
    }
    row.append(element("h3", title));
    if (username) row.append(element("p", username));
    if (!canFill)
      row.append(
        element("p", "Copy only. The saved website couldn’t be verified."),
      );
    row.append(actions);
    return row;
  };

  function render() {
    root.removeAttribute("aria-busy");
    const heading = element("h2", "Vault logins");
    heading.id = "vault-popup-heading";
    root.replaceChildren(heading);
    switch (state.status) {
      case "uninitialized": {
        const link = element("a", "Open Vault in Orumai");
        link.href = new URL(vaultPath, defaultServerUrl).href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        root.append(
          element("p", "Set up your vault in Orumai to use it here."),
          link,
          action(
            "Check vault setup",
            () => {
              void run(async () => {
                const { id } = await readVaultSession();
                const access = await readSnapshot(id);
                if (access) reset();
              }, "Could not check vault setup. Try again.");
            },
            true,
          ),
        );
        break;
      }
      case "locked":
        root.append(
          element("p", "Your vault is locked."),
          passwordForm("Unlock vault", unlock),
        );
        break;
      case "checking": {
        const loading = element("p", "Checking vault…");
        loading.role = "status";
        root.append(loading);
        break;
      }
      case "unlocked": {
        const { matches } = state;
        const lockButton = action("Lock vault", lock, true);
        lockButton.dataset.lockVault = "";
        const header = element("div");
        header.className = "actions";
        header.append(heading, lockButton);
        root.append(header);
        if (matches.length && state.page) {
          const site = element("p", state.page.url.host);
          site.className = "vault-site";
          root.append(site);
        }
        const request = prompt;
        const match =
          request && matches.find(({ item }) => item.id === request.id);
        if (request && match) {
          const label =
            request.action === "fill"
              ? request.target?.kind === "code"
                ? "Fill verification code"
                : "Fill login"
              : `Copy ${request.action}`;
          root.append(
            element(
              "p",
              `Confirm your master password to ${label.toLowerCase()} for ${match.title}.`,
            ),
            passwordForm(label, (password) => useLogin(request, password)),
            action(
              "Cancel",
              () => {
                prompt = undefined;
                error = "";
                render();
              },
              true,
            ),
          );
        } else if (matches.length) {
          const list = element("ul");
          list.className = "vault-logins";
          list.append(...matches.map(loginRow));
          root.append(list);
        } else {
          root.append(
            element(
              "p",
              "No matching logins for this tab. Logins can match on HTTPS pages.",
            ),
          );
        }
        break;
      }
    }
    if (notice)
      root.append(
        createAlert({
          message: notice,
          severity: "success",
          announcement: "status",
        }),
      );
    if (error)
      root.append(
        createAlert({
          message: error,
          severity: "error",
          announcement: "alert",
        }),
      );
  }

  render();
  void restore();
  return unmount;
}
