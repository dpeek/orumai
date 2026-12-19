import { Html as BrowserHtml } from "effect/ui/html";
import type { View } from "effect/ui";
import { attribute, applyAttributes } from "./view-attributes.ts";
import * as stylex from "@stylexjs/stylex";
import type { Html as EffectHtml } from "effect/ui/html";
import { visuallyHiddenStatus } from "./status.ts";
import { brand } from "./tokens.stylex.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

// The default petal from the brand explorer, also used in the favicon.
const petalPath = [
  "M -41.8306 -43.1723",
  "C -40.5766 -45.5167 -39.1483 -47.8288 -37.5444 -50.0847",
  "C -35.9405 -52.3406 -34.1610 -54.5402 -32.2076 -56.6586",
  "C -30.2543 -58.7770 -28.1270 -60.8141 -25.8310 -62.7444",
  "C -23.5350 -64.6747 -21.0703 -66.4982 -18.4454 -68.1891",
  "C -15.8206 -69.8800 -13.0357 -71.4383 -10.1029 -72.8387",
  "C -7.1702 -74.2391 -4.0898 -75.4816 -0.8776 -76.5415",
  "C 2.3345 -77.6015 5.6784 -78.4789 9.1341 -79.1506",
  "C 12.5898 -79.8223 16.1573 -80.2883 19.8132 -80.5272",
  "C 23.4690 -80.7660 27.2132 -80.7778 31.0186 -80.5436",
  "C 34.8240 -80.3094 38.6906 -79.8291 42.5880 -79.0870",
  "C 46.4854 -78.3448 50.4135 -77.3407 54.3389 -76.0622",
  "C 58.2643 -74.7837 62.1869 -73.2308 66.0706 -71.3951",
  "C 69.9542 -69.5594 73.7989 -67.4409 77.5661 -65.0358",
  "C 81.3333 -62.6306 85.0231 -59.9388 88.5952 -56.9613",
  "C 92.1672 -53.9839 95.6216 -50.7207 98.9170 -47.1784",
  "C 102.2124 -43.6360 105.3488 -39.8144 108.2843 -35.7256",
  "C 111.2198 -31.6368 113.9545 -27.2808 116.4469 -22.6754",
  "A 13.4908 13.4908 0 0 1 116.8602 -10.6642",
  "L 103.8083 18.0021",
  "A 1.8887 1.8887 0 0 1 100.2171 17.4685",
  "C 99.6170 12.9562 98.7391 8.5735 97.6125 4.3485",
  "C 96.4859 0.1235 95.1106 -3.9438 93.5178 -7.8301",
  "C 91.9250 -11.7165 90.1147 -15.4220 88.1195 -18.9282",
  "C 86.1242 -22.4345 83.9441 -25.7417 81.6122 -28.8362",
  "C 79.2804 -31.9308 76.7970 -34.8128 74.1952 -37.4736",
  "C 71.5935 -40.1344 68.8735 -42.5740 66.0682 -44.7883",
  "C 63.2628 -47.0026 60.3721 -48.9916 57.4279 -50.7555",
  "C 54.4836 -52.5193 51.4858 -54.0580 48.4648 -55.3756",
  "C 45.4438 -56.6933 42.3996 -57.7898 39.3605 -58.6729",
  "C 36.3214 -59.5560 33.2875 -60.2257 30.2849 -60.6927",
  "C 27.2823 -61.1597 24.3109 -61.4240 21.3943 -61.4992",
  "C 18.4777 -61.5743 15.6159 -61.4604 12.8297 -61.1730",
  "C 10.0434 -60.8857 7.3327 -60.4249 4.7154 -59.8084",
  "C 2.0980 -59.1919 -0.4260 -58.4196 -2.8419 -57.5105",
  "C -5.2577 -56.6014 -7.5655 -55.5554 -9.7533 -54.3926",
  "C -11.9412 -53.2298 -14.0092 -51.9500 -15.9485 -50.5738",
  "C -17.8879 -49.1975 -19.6987 -47.7248 -21.3752 -46.1761",
  "C -23.0516 -44.6274 -24.5937 -43.0027 -25.9984 -41.3223",
  "C -27.4032 -39.6419 -28.6707 -37.9058 -29.8005 -36.1336",
  "A 6.9741 6.9741 0 0 1 -41.8306 -43.1723",
  "Z",
].join(" ");

const petalRotations = [-78.48, -6.48, 65.52, 137.52, 209.52];
const loopDuration = 1500;
const reducedMotion = "@media (prefers-reduced-motion: reduce)";
const supportsGradient =
  "@supports (background: conic-gradient(transparent, color-mix(in srgb, currentColor 50%, transparent)))";

const chase = stylex.keyframes({
  from: { transform: "rotate(98deg)" },
  "79%, 100%": { transform: "rotate(-185deg)" },
});

const styles = stylex.create({
  root: {
    display: "inline-flex",
    flexShrink: 0,
    verticalAlign: "middle",
    color: brand.mark,
  },
  fade: {
    transitionProperty: "opacity",
    transitionDuration: { default: "200ms", [reducedMotion]: "0ms" },
    transitionTimingFunction: "ease-in-out",
  },
  dimmedPetal: {
    opacity: {
      default: 1,
      [supportsGradient]: 0.26,
      [reducedMotion]: 1,
    },
  },
  highlight: { opacity: 0 },
  visibleHighlight: {
    opacity: {
      default: 0,
      [supportsGradient]: 1,
      [reducedMotion]: 0,
    },
  },
  sweep: {
    transformBox: "fill-box",
    transformOrigin: "center",
    animationName: {
      default: "none",
      [supportsGradient]: chase,
      [reducedMotion]: "none",
    },
    animationDuration: `${loopDuration}ms`,
    animationDelay: "var(--orumai-logo-delay)",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
    animationPlayState: "paused",
  },
  runningSweep: { animationPlayState: "running" },
  gradient: {
    inlineSize: "100%",
    blockSize: "100%",
    backgroundImage: `conic-gradient(
      transparent 0deg,
      color-mix(in srgb, currentColor 9%, transparent) 12deg,
      color-mix(in srgb, currentColor 39%, transparent) 27deg,
      color-mix(in srgb, currentColor 81%, transparent) 43deg,
      currentColor 58deg,
      color-mix(in srgb, currentColor 80%, transparent) 75deg,
      color-mix(in srgb, currentColor 39%, transparent) 94deg,
      color-mix(in srgb, currentColor 9%, transparent) 110deg,
      transparent 122deg 360deg
    )`,
  },
});

/** Renders the brand mark and crossfades to Petal Chase while loading. */
export const orumaiLogo = <Message>(
  {
    id,
    loading = false,
    size = 24,
    loadingLabel,
  }: {
    /** Stable, unique ID for this instance's SVG references. */
    id: string;
    loading?: boolean;
    size?: number;
    /** Optional status announcement for a loading indicator with no other live region. */
    loadingLabel?: string;
  },
  h: HtmlBuilder<Message>,
): Html => {
  const petalId = `${id}-petal`;
  const clipId = `${id}-petal-clip`;
  const petalHref = attribute("href", `#${encodeURIComponent(petalId)}`);
  const petalClip = attribute(
    "clip-path",
    `url("#${encodeURIComponent(clipId)}")`,
  );
  const petalClass = stylex.props(styles.fade, loading && styles.dimmedPetal);
  const highlightClass = stylex.props(
    styles.fade,
    styles.highlight,
    loading && styles.visibleHighlight,
  );
  const sweepClass = stylex.props(styles.sweep, loading && styles.runningSweep);
  const gradientClass = stylex.props(styles.gradient);
  const petals = petalRotations.map((rotation, index) => {
    const phase = index === 0 ? 0 : index - petalRotations.length;
    const delay = (phase * loopDuration) / petalRotations.length;
    return h.g.attr("transform", `rotate(${rotation})`).children([
      applyAttributes(h.use, [
        attribute("class", petalClass.className ?? ""),
        petalHref,
      ]).children([]),
      applyAttributes(h.g, [
        attribute("class", highlightClass.className ?? ""),
        petalClip,
      ]).children([
        // The conic gradient pivots around the petal's fitted arc center.
        h.g.attr("transform", "translate(29 15)").children([
          h.g
            .class(sweepClass.className ?? "")
            .style({ "--orumai-logo-delay": `${delay}ms` })
            .children([
              h.foreignObject
                .attr("x", "-132")
                .attr("y", "-132")
                .attr("width", "264")
                .attr("height", "264")
                .children([
                  h.div.class(gradientClass.className ?? "").children([]),
                ]),
            ]),
        ]),
      ]),
    ]);
  });

  return h.span
    .attr("data-slot", "orumai-logo")
    .class(stylex.props(styles.root).className ?? "")
    .children([
      h.svg
        .attr("viewBox", "-140 -140 280 280")
        .attr("width", String(String(size)))
        .attr("height", String(String(size)))
        .attr("fill", "currentColor")
        .attr("aria-hidden", `${true}`)
        .children([
          h.defs.children([
            h.path.attr("id", petalId).attr("d", petalPath).children([]),
            h.clipPath
              .attr("id", clipId)
              .children([applyAttributes(h.use, [petalHref]).children([])]),
          ]),
          ...petals,
        ]),
      ...(loadingLabel
        ? [visuallyHiddenStatus(loading ? loadingLabel : null, h)]
        : []),
    ]);
};

export const orumaiMark = <Message>(h: EffectHtml.H<Message>, id: string) =>
  h.svg
    .class(stylex.props(styles.root).className ?? "")
    .attrs({
      viewBox: "-140 -140 280 280",
      width: "24",
      height: "24",
      fill: "currentColor",
      "aria-hidden": "true",
    })
    .children(
      h.defs.children(h.path.attrs({ id, d: petalPath })),
      petalRotations.map((rotation) =>
        h.use
          .key(String(rotation))
          .attrs({ transform: `rotate(${rotation})`, href: `#${id}` }),
      ),
    );
