import { defaultServerUrl, vaultPath } from "@orumai/core";
import { digestSecret } from "@orumai/core/extension-auth";
import {
  extensionVaultPath,
  type ExtensionVaultLogin,
  ExtensionVaultSnapshot,
} from "@orumai/core/vault";
import {
  decodeVaultSessionKey,
  decryptVaultText,
  encodeVaultSessionKey,
  unlockVault,
  unwrapVaultKey,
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
import { httpsPage, matchesLoginUri } from "./vault-matching.ts";
import {
  readVaultSession,
  requestVaultLock,
  watchVaultSession,
  writeVaultSession,
} from "./vault-session.ts";

const decodeSnapshot = Schema.decodeUnknownSync(ExtensionVaultSnapshot);

type Field = "username" | "password";
type Match = {
  item: ExtensionVaultLogin;
  title: string;
  username: string | null;
};

type State =
  | {
      status: "checking" | "locked" | "uninitialized";
    }
  | { status: "unlocked"; sessionId: string; matches: readonly Match[] };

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

const matchingKey = async (
  item: ExtensionVaultLogin,
  key: VaultKey,
  page: URL,
) => {
  if (!item.uris.some(({ uri }) => uri !== null)) return null;
  const itemKey = await unwrapVaultKey(item.wrappedKey, key);
  for (const { uri, match } of item.uris) {
    if (uri === null || match === 4 || match === 5) continue;
    if (matchesLoginUri(page, await decryptVaultText(uri, itemKey), match))
      return itemKey;
  }
  return null;
};

async function findMatches(
  snapshot: ExtensionVaultSnapshot,
  key: VaultKey,
  page: URL,
) {
  const matches = await Promise.allSettled(
    snapshot.logins.map(async (item): Promise<Match | null> => {
      if (item.username === null && item.password === null) return null;
      const itemKey = await matchingKey(item, key, page);
      if (!itemKey) return null;
      return {
        item,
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
  let prompt: { id: string; field: Field } | undefined;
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
      (await serverRequest(extensionVaultPath, connection.secret, {}, signal));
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

  const copy = (id: string, field: Field, password?: string) =>
    run(async () => {
      if (state.status !== "unlocked") return;
      const { sessionId, matches } = state;
      const page = await currentPage();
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
      const itemKey =
        listed && item && item.revision === listed.revision && page
          ? await matchingKey(item, key, page.url)
          : null;
      if (!item || !itemKey || item[field] === null) {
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
      const value = needsPassword
        ? null
        : await decryptVaultText(item[field], itemKey);
      await withVaultAccess(sessionId, connection, async () => {
        const latestPage = await currentPage();
        checkPopup();
        if (!samePage(page, latestPage)) {
          state = { status: "unlocked", sessionId, matches: [] };
          prompt = undefined;
          error =
            "The active tab changed. Reopen the popup to see its matches.";
          return;
        }
        if (value === null) {
          prompt = { id, field };
          return;
        }
        await navigator.clipboard.writeText(value);
        prompt = undefined;
        notice = field === "username" ? "Username copied." : "Password copied.";
      });
    }, `Could not copy the ${field}. Try again.`);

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

  const loginRow = ({ item, title, username }: Match) => {
    const row = element("li");
    row.className = "vault-login";
    const actions = element("div");
    actions.className = "vault-copy-actions";
    for (const field of ["username", "password"] as const) {
      if (item[field] === null) continue;
      const button = action(
        `Copy ${field}`,
        () => {
          void copy(item.id, field);
        },
        true,
      );
      button.setAttribute("aria-label", `Copy ${field} for ${title}`);
      actions.append(button);
    }
    row.append(element("h3", title));
    if (username) row.append(element("p", username));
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
        const request = prompt;
        const match =
          request && matches.find(({ item }) => item.id === request.id);
        if (request && match) {
          root.append(
            element(
              "p",
              `Confirm your master password to copy the ${request.field} for ${match.title}.`,
            ),
            passwordForm(`Copy ${request.field}`, (password) =>
              copy(request.id, request.field, password),
            ),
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
        const lockButton = action("Lock vault", lock, true);
        lockButton.dataset.lockVault = "";
        root.append(lockButton);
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
