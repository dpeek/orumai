import { detailSection, outlineIcon, spinnerIcon } from "@orumai/ui/effect";
import type { Html } from "effect/ui/html";
import type { TaskRun } from "./task-run-contract.ts";
import { runDisplay, runReason } from "./task-run-display.ts";
import { previewDetails } from "./task-run-preview.ts";

export const runActivity = <Message>(
  run: TaskRun,
  now: number,
  h: Html.H<Message>,
) => {
  const display = runDisplay(run, now);
  return (
    display &&
    h.span
      .class("task-row-value")
      .attrs(display.dataAttributes)
      .children(
        display.spinning
          ? spinnerIcon(h, 16)
          : outlineIcon(h, display.iconPaths),
        h.span.children(display.label),
      )
  );
};

export const latestRunDetails = <Message>(
  run: TaskRun,
  now: number,
  h: Html.H<Message>,
) => {
  const reason = runReason(run, now);
  const { summary, previewUrl } = previewDetails(run);
  const resultUrl = run.reviewUrl ?? run.deploymentUrl;
  return detailSection(
    {
      title: "Latest run",
      content: h.div
        .class("task-latest-run")
        .children(
          h.div.attr("role", "status").children(runActivity(run, now, h)),
          summary && h.p.children(summary),
          reason && h.p.children(reason),
          previewUrl &&
            h.a
              .attrs({ href: previewUrl, target: "_blank", rel: "noreferrer" })
              .children("Preview"),
          resultUrl &&
            h.a
              .attrs({ href: resultUrl, target: "_blank", rel: "noreferrer" })
              .children(
                run.reviewUrl ? "View review branch" : "View deployment",
              ),
        ),
    },
    h,
  );
};
