import { toastStack } from "@orumai/ui";
import type { HtmlBuilder } from "foldkit/html";
import { Message, toastEntries, type Model } from "./notifications.ts";

export const notificationView = <Parent>(
  model: Model,
  emit: (message: Message) => Parent,
  h: HtmlBuilder<Parent>,
) => {
  const { generation } = model;
  return h.div(
    [h.Class("notification-anchor")],
    [
      toastStack(
        {
          id: `notifications-${generation}`,
          entries: toastEntries(model),
          onDismiss: (id) => emit(Message.Dismissed({ generation, id })),
          onAction: (id) => emit(Message.Activated({ generation, id })),
        },
        h,
      ),
    ],
  );
};
