import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const dailyID = "com.dpeek.orumai";
export const devID = dailyID + ".dev";
export const provider = "Contents/PlugIns/OrumaiProvider.appex";
export const plist = "Contents/Info.plist";

export function directory(path: string) {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) return false;
  if (!entry.isDirectory())
    throw new Error("Expected a directory, refusing to change " + path);
  return true;
}

function readProfile(path: string) {
  const profile = execFileSync("/usr/bin/security", ["cms", "-D", "-i", path], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const extract = (name: string, type: string) =>
    execFileSync("/usr/bin/plutil", ["-extract", name, type, "-o", "-", "-"], {
      input: profile,
      encoding: "utf8",
    }).trim();
  const entitlements = JSON.parse(extract("Entitlements", "json"));
  return {
    appID: entitlements["com.apple.application-identifier"] as string,
    autoFill:
      entitlements[
        "com.apple.developer.authentication-services.autofill-credential-provider"
      ] === true,
    expiration: Date.parse(extract("ExpirationDate", "raw")),
  };
}

// Never guess from a developer certificate alone. Only a team with profiles
// for this exact pair of identifiers can be inferred.
export function signingTeam(id: string) {
  const specified = process.env.DEVELOPMENT_TEAM;
  if (specified) {
    if (!/^[A-Z0-9]{10}$/.test(specified))
      throw new Error("Invalid DEVELOPMENT_TEAM.");
    return specified;
  }
  const ids = new Set<string>();
  for (const folder of ["Developer/Xcode/UserData", "MobileDevice"]) {
    const path = join(homedir(), "Library", folder, "Provisioning Profiles");
    if (!directory(path)) continue;
    for (const file of readdirSync(path)) {
      if (!file.endsWith(".provisionprofile")) continue;
      try {
        const profile = readProfile(join(path, file));
        if (profile.autoFill && profile.expiration > Date.now())
          ids.add(profile.appID);
      } catch {
        // An unreadable profile cannot identify a usable team.
      }
    }
  }
  const teams = [...ids]
    .map((item) => item.split(".")[0]!)
    .filter(
      (team) =>
        /^[A-Z0-9]{10}$/.test(team) &&
        ids.has(team + "." + id) &&
        ids.has(team + "." + id + ".provider"),
    );
  const matches = new Set(teams);
  if (matches.size > 1)
    throw new Error("Multiple Apple teams match. Set DEVELOPMENT_TEAM.");
  return [...matches][0];
}

export function info(bundle: string) {
  return JSON.parse(
    execFileSync(
      "/usr/bin/plutil",
      ["-convert", "json", "-o", "-", join(bundle, plist)],
      {
        encoding: "utf8",
      },
    ),
  ) as Record<string, unknown>;
}

export function assertStopped(bundle: string) {
  const processes = execFileSync("/bin/ps", ["-ax", "-o", "comm="], {
    encoding: "utf8",
  });
  if (
    processes.split("\n").some((path) => path.startsWith(bundle + "/Contents/"))
  ) {
    throw new Error(
      "Quit " + bundle + " and close its AutoFill sheet before replacing it.",
    );
  }
}

export type Build = { revision: string; digest: string };

export function verifySigned(
  bundle: string,
  id: string,
  team: string,
  allowExpired = false,
) {
  const group = team + "." + id + ".autofill";
  const host = info(bundle);
  const revision = host.OrumaiRevision;
  const digest = host.OrumaiSourceDigest;
  if (
    typeof revision !== "string" ||
    !/^(local-)?[0-9a-f]{40}$/.test(revision) ||
    typeof digest !== "string" ||
    !/^[0-9a-f]{64}$/.test(digest)
  ) {
    throw new Error(
      "Missing signed revision metadata. Refusing to replace " + bundle,
    );
  }
  let expires = Infinity;
  for (const part of ["", provider]) {
    const path = join(bundle, part);
    const expected = part ? id + ".provider" : id;
    const appID = team + "." + expected;
    const details = part ? info(path) : host;
    const requirement =
      'anchor apple generic and identifier "' +
      expected +
      '" and certificate leaf[subject.OU] = "' +
      team +
      '"';
    execFileSync("/usr/bin/codesign", [
      "--verify",
      "--strict",
      "--deep",
      "-R=" + requirement,
      path,
    ]);
    const signature = spawnSync("/usr/bin/codesign", [
      "-dvv",
      "--entitlements",
      ":-",
      path,
    ]);
    if (signature.status !== 0)
      throw new Error("Could not read the signature for " + path);
    const ent = JSON.parse(
      execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", "-"], {
        input: signature.stdout,
        encoding: "utf8",
      }),
    );
    const profile = readProfile(
      join(path, "Contents/embedded.provisionprofile"),
    );
    const groups = part ? [group] : [appID, group];
    if (
      profile.appID !== appID ||
      !profile.autoFill ||
      !(profile.expiration > 0) ||
      (!allowExpired && profile.expiration <= Date.now()) ||
      details.CFBundleIdentifier !== expected ||
      details.OrumaiAccessGroup !== group ||
      details.OrumaiDevPort !== host.OrumaiDevPort ||
      (id === dailyID && details.OrumaiDevPort !== undefined) ||
      details.OrumaiRevision !== revision ||
      details.OrumaiSourceDigest !== digest ||
      ent["com.apple.application-identifier"] !== appID ||
      ent[
        "com.apple.developer.authentication-services.autofill-credential-provider"
      ] !== true ||
      JSON.stringify(ent["keychain-access-groups"]) !==
        JSON.stringify(groups) ||
      (part &&
        (!ent["com.apple.security.app-sandbox"] ||
          !ent["com.apple.security.network.client"])) ||
      (id === dailyID &&
        (ent["com.apple.security.get-task-allow"] ||
          !signature.stderr.toString().includes("(runtime)") ||
          details.NSAppTransportSecurity !== undefined))
    ) {
      throw new Error(
        "Invalid app identity, profile or capabilities for " + path,
      );
    }
    expires = Math.min(expires, profile.expiration);
  }
  return { revision, digest, expires };
}

// Both names must be on the same volume. RENAME_SWAP keeps a complete app
// at the destination even if this process is interrupted during replacement.
export function moveBundle(
  source: string,
  destination: string,
  exchange: boolean,
) {
  execFileSync("/usr/bin/swift", [
    "-e",
    `
    import Darwin
    let args = CommandLine.arguments
    let flags = args[3] == "swap" ? RENAME_SWAP : RENAME_EXCL
    if renamex_np(args[1], args[2], UInt32(flags)) != 0 {
      perror("Installing Orumai")
      exit(1)
    }
  `,
    source,
    destination,
    exchange ? "swap" : "new",
  ]);
}
