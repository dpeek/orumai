import { Schema } from "effect";
import { View } from "effect/ui";
import { Html } from "effect/ui/html";
import { viewDispatch, withViewDispatch } from "@orumai/ui/view-attributes";

type Content<Message> =
  View.Content<Message> | string | false | null | undefined;
// These controls are rendered in a route and dispatch through the shell.
const sectionSlots = ["screenSwitcher", "relationFilter", "savedViews"] as const;
type SectionSlot = (typeof sectionSlots)[number];
type Outlets = Readonly<Record<SectionSlot, View.Outlet>>;
type Slots<Message> = Partial<Record<SectionSlot, View.Input<Message>>>;
type Render = (h: Html.H<any>, outlets: Outlets) => Content<any>;
const Render = Schema.declare(
  (value): value is Render => typeof value === "function",
);
const Dispatch = Schema.declare(
  (value): value is (message: any) => void => typeof value === "function",
);

const Section = Html.component({
  name: "RouteSection",
  props: Schema.Struct({ render: Render, dispatch: Dispatch }),
  model: Schema.Void,
  message: Schema.Any,
  events: Schema.Any,
  slots: sectionSlots,
}).make({
  init: () => undefined,
  update: ($, message) => $.emit(message),
  view: (h) =>
    h.div
      .class("route-section")
      .style({ display: "contents" })
      .children(h.props.render(withViewDispatch(h, h.props.dispatch), h.slots)),
});

type SectionView<Model, Message, Inputs = never> = [Inputs] extends [never]
  ? (model: Model, h: Html.H<Message>) => Content<Message>
  : (model: Model, inputs: Inputs, h: Html.H<Message>) => Content<Message>;

export function renderSection<Parent, Model, Message>(
  h: Html.H<Parent>,
  options: {
    slotId: string;
    view: SectionView<Model, Message>;
    model: Model;
    toParentMessage: (message: Message) => Parent;
  },
): View.Child<Parent>;
export function renderSection<Parent, Model, Message, Inputs>(
  h: Html.H<Parent>,
  options: {
    slotId: string;
    view: SectionView<Model, Message, Inputs>;
    model: Model;
    viewInputs: Inputs;
    toParentMessage: (message: Message) => Parent;
  },
): View.Child<Parent>;
export function renderSection<Parent, Model, Message, Inputs>(
  h: Html.H<Parent>,
  options: {
    slotId: string;
    view: SectionView<Model, Message, Inputs>;
    model: Model;
    slots: Slots<Parent>;
    viewInputs: (outlets: Outlets) => Inputs;
    toParentMessage: (message: Message) => Parent;
  },
): View.Child<Parent>;
export function renderSection<Parent>(
  h: Html.H<Parent>,
  options: {
    slotId: string;
    view: (...args: any[]) => Content<any>;
    model: unknown;
    toParentMessage: (message: any) => Parent;
  } & (
    | { slots: Slots<Parent>; viewInputs: (outlets: Outlets) => unknown }
    | { slots?: never; viewInputs?: unknown }
  ),
): View.Child<Parent> {
  const { slotId, view, model, toParentMessage } = options;
  const render: Render =
    options.slots !== undefined
      ? (h, outlets) => view(model, options.viewInputs(outlets), h)
      : "viewInputs" in options
        ? (h) => view(model, options.viewInputs, h)
        : (h) => view(model, h);
  return Section(h, {
    key: slotId,
    ...(options.slots && { slots: options.slots }),
    props: {
      render,
      dispatch: (message) => viewDispatch(h)?.(toParentMessage(message)),
    },
    onEmit: toParentMessage,
  });
}
