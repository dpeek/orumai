import { Schema } from "effect";
import { View } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlScene } from "effect/ui/html/testing";

type Input<Message> = View.Content<Message> | string | false | null | undefined;

let builder: Html.H<never> | undefined;
const CaptureHtml = Html.component({
  name: "CaptureTestHtml",
  model: Schema.Void,
  message: Schema.Never,
}).make({
  init: () => undefined,
  update: ($) => $.model,
  view: (h) => {
    builder = h;
    return h.div;
  },
});
void HtmlScene.start(CaptureHtml, {}).view;
if (!builder) throw new Error("Could not initialize the test HTML builder");
export const html: Html.H<never> = builder;

export const routeScene = <Model, Message, Outcome>(
  route: {
    update: (
      model: Model,
      message: Message,
    ) => { model: Model; outMessage?: Outcome };
    view: (model: Model, h: Html.H<Message>) => Input<Message>;
  },
  initial: Model,
) => {
  const Route = Html.component({
    name: "TestRoute",
    model: Schema.declare((_: unknown): _ is Model => true),
    message: Schema.declare((_: unknown): _ is Message => true),
    events: Schema.declare((_: unknown): _ is Outcome => true),
  }).make({
    init: () => initial,
    update: ($, message) => {
      const result = route.update($.model, message);
      const next = $.set(result.model);
      return result.outMessage === undefined
        ? next
        : next.emit(result.outMessage);
    },
    view: (h, model) => h.div.children(route.view(model, h)),
  });
  return HtmlScene.make(Route, {});
};

// HtmlScene renders the route but leaves regular child components opaque.
// Keep the caller's action props and dispatch visible to route-level assertions.
export const testDetailToolbar = (ui: typeof import("@orumai/ui")) => ({
  ...ui,
  DetailToolbar: <Message>(
    props: Parameters<typeof ui.DetailToolbar<Message>>[0],
    h: Html.H<Message>,
  ) =>
    h.header
      .attr("data-slot", "detail-toolbar")
      .children([
        props.navigation,
        ...(props.secondary ?? []),
        props.primary,
        props.more,
      ]),
  ToolbarAction: <Message>(
    props: Parameters<typeof ui.ToolbarAction<Message>>[0],
    h: Html.H<Message>,
  ) =>
    props.href === undefined
      ? h.button
          .attr("aria-label", props.label)
          .on("click", props.onPress)
          .children(props.label)
      : h.a
          .attrs({
            href: props.href,
            "aria-label": props.label,
            target: props.newTab ? "_blank" : undefined,
            rel: props.newTab ? "noopener noreferrer" : undefined,
            download: props.download,
          })
          .children(props.label),
});
