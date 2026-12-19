import { Html as BrowserHtml } from "effect/ui/html";
import type { Html as EffectHtml } from "effect/ui/html";
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

export const noiseIconPath = "M3 10v4m4-7v10m5-14v18m5-14v10m4-7v4";

export const linkIconPaths = [
  "M10 13a4 4 0 0 0 6 .4l4-4a4 4 0 0 0-5.7-5.7L12 6",
  "M14 11a4 4 0 0 0-6-.4l-4 4a4 4 0 0 0 5.7 5.7L12 18",
] as const;

export const lockIconPaths = [
  "M7.5 10V7a4.5 4.5 0 1 1 9 0v3",
  "M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM12 14v3",
] as const;

export const mailIconPaths = [
  "M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z",
  "m3 7 9 6 9-6",
] as const;

export const chatIconPaths = [
  "M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l1.7-4.2A8.5 8.5 0 1 1 21 11.5Z",
  "M8 10h8m-8 4h5",
] as const;

export const editIconPaths = [
  "m4 16 11-11a2.8 2.8 0 0 1 4 4L8 20H4v-4zm9-9 4 4",
] as const;

export const searchIconPaths = [
  "M21 21l-4.35-4.35",
  "M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z",
] as const;

export const calendarIconPaths = [
  "M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z",
  "M3 10h18M8 3v4m8-4v4m-8 8h2m4 0h2",
] as const;

export const taskIconPaths = [
  "m3 7 2 2 4-4m2 3h10",
  "m3 16 2 2 4-4m2 3h10",
] as const;

export const peopleIconPaths = [
  "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-3.87",
  "M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm3-3.87a4 4 0 0 1 0 7.75",
] as const;

export const buildingIconPaths = [
  "M3 21h18M5 21V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16",
  "M9 7h.01M15 7h.01M9 11h.01M15 11h.01M9 15h.01M15 15h.01M10 21v-3h4v3",
] as const;

export const cloudIconPaths = [
  "M6 18a4 4 0 1 1 .7-7.94A6 6 0 0 1 18.46 11H19a3.5 3.5 0 0 1 0 7Z",
] as const;

// Lucide icons. See THIRD_PARTY_NOTICES.md.
export const hashIconPaths = [
  "M4 9h16",
  "M4 15h16",
  "M10 3l-2 18",
  "M16 3l-2 18",
] as const;
export const listFilterIconPaths = ["M3 6h18", "M7 12h10", "M10 18h4"] as const;
export const squareChartGanttIconPaths = [
  "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z",
  "M9 8h7",
  "M8 12h6",
  "M11 16h5",
] as const;
export const messageCircleIconPaths = [
  "M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719",
] as const;
const circleIconPath = "M22 12a10 10 0 1 0-20 0 10 10 0 1 0 20 0Z";
export const circleDashedIconPaths = [
  "M10.1 2.182a10 10 0 0 1 3.8 0",
  "M13.9 21.818a10 10 0 0 1-3.8 0",
  "M17.609 3.721a10 10 0 0 1 2.69 2.7",
  "M2.182 13.9a10 10 0 0 1 0-3.8",
  "M20.279 17.609a10 10 0 0 1-2.7 2.69",
  "M21.818 10.1a10 10 0 0 1 0 3.8",
  "M3.721 6.391a10 10 0 0 1 2.7-2.69",
  "M6.391 20.279a10 10 0 0 1-2.69-2.7",
] as const;
export const circleDotDashedIconPaths = [
  ...circleDashedIconPaths,
  "M13 12a1 1 0 1 0-2 0 1 1 0 0 0 2 0Z",
] as const;
export const clockIconPaths = [circleIconPath, "M12 6v6l4 2"] as const;
export const userCheckIconPaths = [
  "m16 11 2 2 4-4",
  "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2",
  "M13 7a4 4 0 1 0-8 0 4 4 0 1 0 8 0Z",
] as const;
export const circleCheckIconPaths = [
  circleIconPath,
  "m16 9-5.5 5.5L8 12",
] as const;
export const circleXIconPaths = [circleIconPath, "m15 9-6 6m0-6 6 6"] as const;
export const signalLowIconPaths = ["M2 20h.01", "M7 20v-4"] as const;
export const signalMediumIconPaths = [
  ...signalLowIconPaths,
  "M12 20v-8",
] as const;
export const signalHighIconPaths = [
  ...signalMediumIconPaths,
  "M17 20V8",
] as const;
export const flameIconPaths = [
  "M12 3q1 4 4 6.5t3 5.5a1 1 0 0 1-14 0 5 5 0 0 1 1-3 1 1 0 0 0 5 0c0-2-1.5-3-1.5-5q0-2 2.5-4",
] as const;

export const filesIconPaths = [
  "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z",
] as const;

export const uploadIconPaths = [
  "M12 16V3m-5 5 5-5 5 5",
  "M3 16v3a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-3",
] as const;

export const trashIconPaths = [
  "M3 6h18M9 6V4h6v2m4 0-1 14H6L5 6m5 4v6m4-6v6",
] as const;

export const outlineIcon = <Message>(
  h: HtmlBuilder<Message>,
  paths: readonly string[],
) =>
  h.svg
    .attr("viewBox", "0 0 24 24")
    .attr("width", "16")
    .attr("height", "16")
    .attr("fill", "none")
    .attr("stroke", "currentColor")
    .attr("stroke-width", "2")
    .attr("stroke-linecap", "round")
    .attr("stroke-linejoin", "round")
    .attr("aria-hidden", `${true}`)
    .children(paths.map((path) => h.path.attr("d", path).children([])));

export const effectOutlineIcon = <Message>(
  h: EffectHtml.H<Message>,
  paths: readonly string[],
  size = 16,
) =>
  h.svg
    .attrs({
      viewBox: "0 0 24 24",
      width: String(size),
      height: String(size),
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .children(paths.map((path) => h.path.attr("d", path)));

export const backIconPaths = ["M19 12H5m7 7-7-7 7-7"] as const;
export const backIcon = <Message>(h: HtmlBuilder<Message>) =>
  outlineIcon(h, backIconPaths);

export const plusIconPaths = ["M12 5v14M5 12h14"] as const;

export const plusIcon = <Message>(h: HtmlBuilder<Message>, size: string) =>
  h.svg
    .attr("viewBox", "0 0 24 24")
    .attr("width", String(size))
    .attr("height", String(size))
    .attr("fill", "none")
    .attr("stroke", "currentColor")
    .attr("stroke-width", "2")
    .attr("stroke-linecap", "round")
    .attr("aria-hidden", `${true}`)
    .children(plusIconPaths.map((path) => h.path.attr("d", path).children([])));

const ellipsisCenters = [5, 12, 19] as const;

// Lucide's radius-one circles for renderers that draw icons from paths.
export const ellipsisIconPaths = ellipsisCenters.map(
  (x) => `M${x - 1} 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0Z`,
);

export const ellipsisIcon = <Message>(h: HtmlBuilder<Message>) =>
  h.svg
    .attr("viewBox", "0 0 24 24")
    .attr("width", "16")
    .attr("height", "16")
    .attr("fill", "currentColor")
    .attr("aria-hidden", `${true}`)
    .children(
      ellipsisCenters.map((x) =>
        h.circle
          .attr("cx", String(String(x)))
          .attr("cy", "12")
          .attr("r", "1.5")
          .children([]),
      ),
    );
