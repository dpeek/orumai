import { resolve } from "node:path";

type Runtime = {
  identifier: string;
  version: string;
  platform: string;
  isAvailable: boolean;
  supportedArchitectures: string[];
  supportedDeviceTypes: { identifier: string; productFamily: string }[];
};

// Keep the snapshot and fixture password out of arguments, files and diagnostics.
async function xcrun(stage: string, args: string[], input?: Uint8Array) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => key !== "SDKROOT" && !key.startsWith("SIMCTL_CHILD_"),
    ),
  );
  try {
    const child = Bun.spawn(["xcrun", ...args], {
      env,
      stdin: input ?? "ignore",
      stdout: "pipe",
      stderr: "ignore",
      timeout: input ? 30_000 : 120_000,
      killSignal: "SIGKILL",
    });
    const [code, output] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
    ]);
    if (code === 0) return output.trim();
  } finally {
    input?.fill(0);
  }
  throw new Error(`iPhone simulator failed to ${stage}.`);
}

const byVersion = (a: string, b: string) =>
  a.localeCompare(b, "en", { numeric: true });

export async function withProbeSimulator<T>(
  work: string,
  sources: string[],
  run: (invoke: (request: unknown) => Promise<unknown>) => Promise<T>,
): Promise<T> {
  const arch = process.arch === "arm64" ? "arm64" : "x86_64";
  const { runtimes } = JSON.parse(
    await xcrun("list runtimes", ["simctl", "list", "runtimes", "--json"]),
  ) as { runtimes: Runtime[] };
  const runtime = runtimes
    .filter(
      (r) =>
        r.isAvailable &&
        r.platform === "iOS" &&
        r.supportedArchitectures.includes(arch) &&
        byVersion(r.version, "18.4") >= 0,
    )
    .sort(
      (a, b) =>
        byVersion(b.version, a.version) ||
        b.supportedDeviceTypes.length - a.supportedDeviceTypes.length,
    )
    .find((r) =>
      r.supportedDeviceTypes.some((d) => d.productFamily === "iPhone"),
    );
  const phone = runtime?.supportedDeviceTypes.find(
    (d) => d.productFamily === "iPhone",
  );
  if (!runtime || !phone)
    throw new Error(
      "Install an iOS 18.4 or newer iPhone simulator runtime in Xcode.",
    );
  const binary = resolve(work, "probe-recovery-ios");
  await xcrun("compile the test client", [
    "--sdk",
    "iphonesimulator",
    "swiftc",
    "-swift-version",
    "6",
    "-target",
    `${arch}-apple-ios18.4-simulator`,
    "-parse-as-library",
    "-D",
    "PROBE_RECOVERY",
    ...sources,
    "-o",
    binary,
  ]);
  const device = await xcrun("create a disposable device", [
    "simctl",
    "create",
    `Orumai Recovery ${crypto.randomUUID()}`,
    phone.identifier,
    runtime.identifier,
  ]);
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(device)) {
    throw new Error("Expected a fresh simulator UUID.");
  }
  // Miniflare can call process.exit on interruption. Keep a synchronous
  // fallback until the disposable device has actually been deleted.
  const cleanup = () => {
    for (const action of ["shutdown", "delete"]) {
      const result = Bun.spawnSync(["xcrun", "simctl", action, device], {
        stdout: "ignore",
        stderr: "ignore",
        timeout: 60_000,
      });
      if (action === "delete" && result.exitCode !== 0)
        console.error("Could not remove test simulator", device);
    }
  };
  process.prependOnceListener("exit", cleanup);
  try {
    await xcrun("boot", ["simctl", "boot", device]);
    console.log(`Testing native client on iOS ${runtime.version} Simulator.`);
    return await run(async (request) => {
      try {
        const input = Buffer.from(JSON.stringify(request) + "\n");
        const result = await xcrun(
          "run the test client",
          ["simctl", "spawn", device, binary],
          input,
        );
        const value: unknown = JSON.parse(result);
        if (value && typeof value === "object" && !Array.isArray(value))
          return value;
      } catch {
        // Never surface JSON parse errors. They may include a response fragment.
      }
      throw new Error("The iPhone simulator test client failed.");
    });
  } finally {
    try {
      await xcrun("shut down", ["simctl", "shutdown", device]);
    } finally {
      await xcrun("delete the disposable device", ["simctl", "delete", device]);
      process.off("exit", cleanup);
    }
  }
}
