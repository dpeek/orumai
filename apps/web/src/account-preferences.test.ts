import { it } from "@effect/vitest";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { afterEach, vi } from "vitest";
import { Preferences } from "./account-preferences.ts";

vi.mock(
  import.meta.resolve("@stylexjs/stylex", import.meta.resolve("@orumai/ui")),
  () => ({
    create: (styles: unknown) => styles,
    defineVars: (tokens: unknown) => tokens,
    createTheme: () => ({}),
    defineMarker: () => ({}),
    defaultMarker: () => ({}),
    keyframes: () => "pulse",
    props: () => ({ className: "test" }),
    when: { ancestor: (selector: string) => selector },
  }),
);

afterEach(() => vi.unstubAllGlobals());

const settings = (userAgent: string, owner = true) => {
  vi.stubGlobal("navigator", { userAgent });
  return HtmlScene.start(Preferences, {
    config: {
      theme: "system",
      themeStatus: "Idle",
      hiddenTaskFields: { priority: false, dueOn: false },
      taskFieldStatus: "Idle",
      vaultAutoLock: owner ? "navigation" : null,
      busy: false,
    },
  });
};

const link = HtmlLocator.role("link", { name: "AutoFill settings…" });

it("sends the vault owner to native AutoFill settings outside the workspace router", () => {
  for (const [suffix, device, href] of [
    ["OrumaiMac/1", "This Mac", "/app/settings/mac-autofill"],
    ["OrumaiMac/1 OrumaiDev/1", "This Mac", "/app/settings/mac-autofill"],
    ["OrumaiMobile/1", "This iPhone", "/app/settings/ios-autofill"],
  ] as const) {
    const scene = settings(`Mozilla/5.0 AppleWebKit/605.1.15 ${suffix}`);
    scene.expect(Locator.text(device)).toExist();
    scene.expect(link).toHaveAttribute("href", href);
    scene.expect(link).toHaveAttribute("target", "_top");
    settings(suffix, false).expect(link).toBeAbsent();
  }
});

it("hides native settings for absent, unsupported or ambiguous client tokens", () => {
  for (const ua of [
    "Safari",
    "OrumaiDev/1",
    "OrumaiMac/10",
    "XOrumaiMac/1",
    "OrumaiMobile/10",
    "XOrumaiMobile/1",
    "OrumaiMac/1 OrumaiMobile/1",
    "OrumaiMobile/1 OrumaiMobile/1",
    "OrumaiMobile/2 OrumaiMac/1",
  ])
    settings(ua).expect(link).toBeAbsent();
});
