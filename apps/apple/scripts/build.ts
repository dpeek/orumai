import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  dailyID,
  devID,
  info,
  plist,
  verifySigned,
  type Build,
} from "./bundles.ts";

// Only native build inputs participate in updates. A Worker-only release
// doesn't replace the app. Copy local releases before testing so a concurrent
// edit cannot slip into a build after its checks have passed.
export function snapshot(apple: string, destination?: string) {
  const hash = createHash("sha256");
  function copy(relative: string) {
    const file = join(apple, relative);
    const stat = lstatSync(file);
    if (stat.isDirectory()) {
      for (const name of readdirSync(file).sort()) {
        if ([".DS_Store", "xcuserdata", "project.xcworkspace"].includes(name))
          continue;
        copy(join(relative, name));
      }
      return;
    }
    if (!stat.isFile())
      throw new Error("Unsupported native build input " + relative);
    let input = file;
    if (destination) {
      input = join(destination, relative);
      mkdirSync(dirname(input), { recursive: true });
      copyFileSync(file, input);
    }
    const data = readFileSync(input);
    hash.update(JSON.stringify([relative, data.length])).update(data);
  }
  for (const file of readdirSync(apple).sort()) {
    if (
      [
        "Package.swift",
        "Sources",
        "Tests",
        "Orumai.xcodeproj",
        "AppIcon.icon",
        "Orumai.icns",
      ].includes(file) ||
      /\.(plist|entitlements)$/.test(file)
    )
      copy(file);
  }
  return hash.digest("hex");
}

export function devPort(value = process.env.ORUMAI_APPLE_DEV_PORT ?? "1337") {
  const port = Number(value);
  if (
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    String(port) !== value
  )
    throw new Error("Choose an ORUMAI_APPLE_DEV_PORT between 1024 and 65535.");
  return port;
}

function run(cwd: string, tool: string, ...args: string[]) {
  execFileSync(tool, args, { cwd, stdio: "inherit" });
}

export function buildSigned(
  apple: string,
  output: string,
  team: string,
  build: Build,
  port?: number,
) {
  const dev = port !== undefined;
  const config = dev ? "Debug" : "Release";
  const derived = join(apple, ".build/xcode-" + config);
  run(
    apple,
    "/usr/bin/xcodebuild",
    "-quiet",
    "-project",
    "Orumai.xcodeproj",
    "-scheme",
    "Orumai",
    "-configuration",
    config,
    "-destination",
    "platform=macOS,arch=" + (process.arch === "arm64" ? "arm64" : "x86_64"),
    "-jobs",
    "4",
    "-derivedDataPath",
    derived,
    "DEVELOPMENT_TEAM=" + team,
    "CODE_SIGN_IDENTITY=Apple Development",
    "ORUMAI_REVISION=" + build.revision,
    "ORUMAI_SOURCE_DIGEST=" + build.digest,
    "ORUMAI_DEV_PORT=" + (port ?? ""),
    "build",
  );
  run(
    apple,
    "/usr/bin/ditto",
    join(derived, "Build/Products", config, "Orumai.app"),
    output,
  );
  const result = verifySigned(output, dev ? devID : dailyID, team);
  if (
    result.revision !== build.revision ||
    result.digest !== build.digest ||
    (dev && info(output).OrumaiDevPort !== String(port))
  )
    throw new Error(
      "Signed app metadata did not match the source being installed.",
    );
}

// Local development remains usable with only the standalone Command Line Tools.
export function buildAdHoc(apple: string, output: string, port: number) {
  run(apple, "/usr/bin/swift", "build", "-j", "4", "--product", "Orumai");
  const bin = execFileSync("/usr/bin/swift", ["build", "--show-bin-path"], {
    cwd: apple,
    encoding: "utf8",
  }).trim();
  const contents = join(output, "Contents");
  for (const dir of ["MacOS", "Resources"])
    mkdirSync(join(contents, dir), { recursive: true });
  copyFileSync(join(bin, "Orumai"), join(contents, "MacOS/Orumai"));
  copyFileSync(
    join(apple, "Orumai.icns"),
    join(contents, "Resources/Orumai.icns"),
  );
  const path = join(output, plist);
  copyFileSync(join(apple, "Info.plist"), path);
  for (const [name, value] of Object.entries({
    CFBundleIdentifier: devID,
    CFBundleName: "Orumai Dev",
    CFBundleDisplayName: "Orumai Dev",
    OrumaiDevPort: String(port),
  })) {
    run(apple, "/usr/bin/plutil", "-replace", name, "-string", value, path);
  }
  for (const key of [
    "OrumaiAccessGroup",
    "OrumaiRevision",
    "OrumaiSourceDigest",
  ])
    run(apple, "/usr/bin/plutil", "-remove", key, path);
  run(apple, "/usr/bin/codesign", "--force", "--sign", "-", output);
  run(apple, "/usr/bin/codesign", "--verify", "--strict", output);
  if (info(output).CFBundleIdentifier !== devID)
    throw new Error("Unexpected development identity.");
}

export function testRelease(apple: string) {
  run(apple, "/usr/bin/swift", "test", "-j", "4");
}
