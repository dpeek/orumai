import {
  childAttributes,
  type ChildAttribute,
  type Html,
  type HtmlBuilder,
} from "foldkit/html";
import { Message, Model } from "./dialog-state.ts";
import { modalDialog } from "./modal-dialog.ts";

export { Model, Message, init, update } from "./dialog-state.ts";
export { dialogFooter as footer } from "./dialog-surface.ts";

export const view = <ParentMessage>(
  {
    model,
    content,
    toParentMessage,
    ...props
  }: Readonly<{
    model: typeof Model.Type;
    title: string;
    content: (initialFocus: ReadonlyArray<ChildAttribute>) => Html;
    size?: "wide" | "extra-wide" | undefined;
    padded?: boolean;
    showHeader?: boolean;
    triggerId?: string;
    showCloseButton?: boolean;
    focusClose?: boolean;
    headerActions?: ReadonlyArray<Html>;
    pending?: boolean;
    toParentMessage: (message: typeof Message.Type) => ParentMessage;
  }>,
  h: HtmlBuilder<ParentMessage>,
): Html =>
  modalDialog(
    {
      ...props,
      id: model.id,
      open: model.isOpen,
      pending: props.pending ?? false,
      content: model.isOpen
        ? content(childAttributes([h.Autofocus(true)]))
        : h.empty,
      onDismiss: () => toParentMessage(Message.RequestedClose()),
      onClosed: () => toParentMessage(Message.CompletedCloseDialog()),
      onUnmount: () => toParentMessage(Message.Unmounted()),
    },
    h,
  );
