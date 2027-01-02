import { defaultServerUrl } from "@orumai/core";
import { digestSecret, ExtensionRequestId } from "@orumai/core/extension-auth";
import { Schema } from "effect";
import { readConnection, readLegacyConnectionIds } from "./access.ts";
import { lockVaultMessage, lockVaultSession } from "./vault-session.ts";

const ApprovalMessage = Schema.Struct({
  type: Schema.Literal("approve-oneapp-extension"),
  id: ExtensionRequestId,
  scope: Schema.Literals(["links", "links-and-vault", "links-vault-and-codes"]),
});
const isApprovalMessage = Schema.is(ApprovalMessage);

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (
    message !== lockVaultMessage ||
    sender.url !== chrome.runtime.getURL("popup.html")
  )
    return;
  void lockVaultSession().then(
    () => respond(true),
    () => respond(false),
  );
  return true;
});

chrome.runtime.onMessageExternal.addListener((message, sender, respond) => {
  if (
    sender.origin !== defaultServerUrl ||
    sender.frameId !== 0 ||
    sender.tab?.id === undefined ||
    !isApprovalMessage(message)
  )
    return;

  const tabId = sender.tab.id;
  const readApproval = async () => {
    const connection = await readConnection();
    if (
      connection?.id !== message.id ||
      connection.approvalTab !== tabId ||
      connection.pendingUntil <= Date.now()
    )
      return null;
    return {
      id: connection.id,
      digest: await digestSecret(connection.secret),
      scope: message.scope,
      replaces: await readLegacyConnectionIds(),
    };
  };
  void readApproval().then(respond, () => respond(null));
  return true;
});
