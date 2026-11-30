import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { appName } from "@orumai/core";
import type { ThemePreference } from "../account-contract.ts";

type ConnectionAccount = { email: string | null; theme: ThemePreference };

export const readConnectionAccount = (db: WorkerEnv["DB"], subjectId: string) =>
  db
    .prepare(
      `SELECT a.theme, i.value AS email
     FROM accounts a
     LEFT JOIN oneapp_auth_identifiers i ON i.subject_id = a.id
       AND i.namespace = 'email' AND i.active = 1
     WHERE a.id = ?1`,
    )
    .bind(subjectId)
    .first<ConnectionAccount>();

export const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

export const renderConnectionPage = ({
  title,
  account,
  content,
}: {
  title: string;
  account?: ConnectionAccount | null;
  content: string;
}) => `<!doctype html>
<html lang="en"${account?.theme === "light" || account?.theme === "dark" ? ` data-theme="${account.theme}"` : ""}>
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light dark">
    <title>${escapeHtml(title)} · ${appName}</title>
    <link rel="stylesheet" href="/connection-page.css">
  </head>
  <body>
    <main class="connection-page">
      <article class="connection-card" aria-labelledby="connection-title">
        <header>
          <p class="connection-brand">${appName}</p>
          <h1 id="connection-title">${escapeHtml(title)}</h1>
        </header>
        ${account?.email ? `<p class="connection-account">Signed in as <strong>${escapeHtml(account.email)}</strong></p>` : ""}
        ${content}
      </article>
    </main>
  </body>
</html>`;
