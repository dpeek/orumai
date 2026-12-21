import { Effect, Option, Schema } from "effect";
import { Component, Mount } from "effect/ui";

const Scroll = Schema.Struct({
  href: Schema.String,
  results: Schema.Number,
  detail: Schema.Number,
});
const ScrollHistory = Schema.Struct({ searchScroll: Scroll });

const selector = {
  results: ".search-workspace .workspace-results",
  detail: ".search-workspace [data-search-mail-reader]",
};

export const rememberSearchScroll = () => {
  const searchScroll = {
    href: location.href,
    results: document.querySelector(selector.results)?.scrollTop ?? 0,
    detail: document.querySelector(selector.detail)?.scrollTop ?? 0,
  };
  history.replaceState({ ...history.state, searchScroll }, "");
};

export const searchScroll = () => {
  const state = Schema.decodeUnknownOption(ScrollHistory)(history.state);
  return Option.isSome(state) && state.value.searchScroll.href === location.href
    ? state.value.searchScroll
    : undefined;
};

export const RestoreSearchScroll = Mount.make(
  "RestoreSearchScroll",
  { args: { pane: Schema.Literals(["results", "detail"]) } },
  (node: HTMLElement, { pane }) =>
    Effect.callback<typeof Component.noop>((resume) => {
      const saved = searchScroll();
      const done = () => resume(Effect.succeed(Component.noop));
      if (!saved?.[pane]) return done();
      const { href, [pane]: top } = saved;

      // The pane may mount before the search or message requests complete.
      const events = new AbortController();
      const changes = new MutationObserver(restore);
      function stop() {
        changes.disconnect();
        events.abort();
      }
      function finish() {
        stop();
        done();
      }
      function restore() {
        if (location.href !== href) {
          finish();
        } else if (node.scrollHeight - node.clientHeight >= top) {
          node.scrollTop = top;
          finish();
        }
      }
      changes.observe(node, { childList: true, subtree: true });
      for (const event of ["wheel", "touchstart", "pointerdown", "keydown"])
        node.addEventListener(event, finish, { signal: events.signal });
      restore();
      return Effect.sync(stop);
    }),
);
