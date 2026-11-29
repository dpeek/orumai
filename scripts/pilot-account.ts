import { open } from "node:fs/promises";
import { parseArgs } from "node:util";
import {
  disablePilotPath,
  invitationsPath,
} from "../apps/web/src/account-invitation-contract.ts";

const usage =
  "Usage: bun run pilot:account <invite EMAIL | disable ACCOUNT_ID> --origin ORIGIN " +
  "[--dev-env FILE --local-link-file FILE]";

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      origin: { type: "string" },
      "dev-env": { type: "string" },
      "local-link-file": { type: "string" },
    },
  });
  const [action, target] = positionals;
  if (
    positionals.length !== 2 ||
    !target ||
    !values.origin ||
    (action !== "invite" && action !== "disable")
  )
    throw new Error(usage);
  const url = URL.parse(values.origin);
  if (!url || url.href !== url.origin + "/")
    throw new Error("Use a stage origin without a path or credentials.");
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(local && url.protocol === "http:"))
    throw new Error("Use HTTPS or a local test stage on loopback.");
  if (!local && (values["dev-env"] || values["local-link-file"]))
    throw new Error("Local fixture options require a loopback origin.");
  const linkPath = values["local-link-file"];
  if (action === "invite" && local && !linkPath)
    throw new Error("Supply --local-link-file for the local invitation.");
  if (linkPath && action !== "invite") throw new Error(usage);

  let email: string | undefined;
  let password: string | undefined;
  if (values["dev-env"]) {
    const result = Bun.spawnSync(
      [
        process.execPath,
        "--env-file",
        values["dev-env"],
        "-e",
        "process.stdout.write(JSON.stringify([Bun.env.OWNER_EMAIL, Bun.env.OWNER_PASSWORD]))",
      ],
      { env: { PATH: process.env.PATH }, stderr: "pipe" },
    );
    if (!result.success)
      throw new Error("Could not read the local sign-in file.");
    [email, password] = JSON.parse(result.stdout.toString());
  } else {
    email = process.env.ORUMAI_OPERATOR_EMAIL;
    if (process.stdin.isTTY)
      throw new Error(
        "Pipe the owner password on stdin and set ORUMAI_OPERATOR_EMAIL.",
      );
    password = (await Bun.stdin.text()).replace(/\r?\n$/u, "");
  }
  if (!email || !password)
    throw new Error("Owner sign-in values are required.");

  const post = (path: string, body: object, cookie?: string) =>
    fetch(new URL(path, url), {
      method: "POST",
      headers: {
        origin: url.origin,
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
        ...(cookie ? { cookie } : {}),
      },
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      body: JSON.stringify(body),
    });
  const signedIn = await post("/api/auth/signIn", {
    payload: { email, password },
  });
  const cookie = signedIn.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  await signedIn.body?.cancel();
  if (!signedIn.ok || !cookie)
    throw new Error(`Owner sign-in failed (${signedIn.status}).`);

  try {
    // Reserve the fixture path before issuing an invitation to avoid losing its link.
    const linkFile = linkPath ? await open(linkPath, "wx", 0o600) : undefined;
    try {
      const response = await post(
        action === "invite" ? invitationsPath : disablePilotPath,
        action === "invite" ? { email: target } : { accountId: target },
        cookie,
      );
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Pilot account ${action} failed (${response.status}).`);
      }
      if (action === "disable") {
        console.log("Pilot account disabled.");
        return;
      }
      const { accountId, expiresAt, link } = (await response.json()) as {
        accountId: string;
        expiresAt: number;
        link?: string;
      };
      if (linkFile) {
        if (!link)
          throw new Error("The local server did not supply a fixture link.");
        await linkFile.writeFile(link + "\n");
      }
      console.log(
        `Invitation issued for account ${accountId}. Expires ${new Date(expiresAt).toISOString()}.`,
      );
    } finally {
      await linkFile?.close();
    }
  } finally {
    const signedOut = await post("/api/auth/signOut", {}, cookie);
    await signedOut.body?.cancel();
    if (!signedOut.ok)
      throw new Error(
        `Operator session sign-out failed (${signedOut.status}).`,
      );
  }
}

await main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : "Pilot account command failed.",
  );
  process.exitCode = 1;
});
