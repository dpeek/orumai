import { join } from "node:path";
import { approveCutover } from "./production-cutover.ts";

const [from, to, ...extra] = process.argv.slice(2);
if (!from || !to || extra.length)
  throw new Error(
    "Usage: bun --no-env-file scripts/approve-cutover.ts <live-sha> <candidate-sha>",
  );
await approveCutover(join(import.meta.dir, ".."), { from, to });
console.log(`Approved one manual production cutover from ${from} to ${to}.`);
