const [socket, ...args] = process.argv.slice(2);
if (!socket || !args.length) {
  console.error("Provide an Agent Browser command. Try: skills list");
  process.exit(1);
}

try {
  const pipeInput = args.includes("--stdin") || args[0] === "batch";
  const input = pipeInput ? await Bun.stdin.text() : undefined;
  const response = await fetch("http://localhost/", {
    unix: socket,
    method: "POST",
    body: JSON.stringify({ args, input }),
    signal: AbortSignal.timeout(65_000),
  });
  const result = (await response.json()) as {
    code: number;
    stdout?: string;
    stderr?: string;
    screenshot?: { path: string; contents: string };
  };
  if (result.screenshot)
    await Bun.write(
      result.screenshot.path,
      Buffer.from(result.screenshot.contents, "base64"),
    );
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exitCode = result.code;
} catch {
  console.error("The runner's managed browser session is unavailable.");
  process.exitCode = 1;
}
