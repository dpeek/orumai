import { workspacePath } from "@orumai/core";
import { Effect } from "effect";
import { checkBrowserSession } from "./browser-session.ts";
import { rootBitwardenAuthorization } from "./connection-routes.ts";

const authorization = rootBitwardenAuthorization(new URL(window.location.href));
if (authorization) {
  window.location.replace(authorization);
} else {
  void Effect.runPromise(
    checkBrowserSession.pipe(Effect.orElseSucceed(() => null)),
  ).then((account) => {
    if (account) window.location.replace(workspacePath);
  });
}
