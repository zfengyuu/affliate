/// <reference types="node" />

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8");

function readOklchTokens(selector: string) {
  const selectorIndex = css.indexOf(`${selector} {`);
  if (selectorIndex < 0) throw new Error(`Missing theme block ${selector}`);
  const openBrace = css.indexOf("{", selectorIndex);
  const closeBrace = css.indexOf("}", openBrace);
  const block = css.slice(openBrace + 1, closeBrace);
  const tokens = new Map<string, string>();

  for (const match of block.matchAll(/--([\w-]+):\s*(oklch\([^;]+\));/g)) {
    tokens.set(match[1], match[2]);
  }

  return tokens;
}

function toLinearSrgb(value: string) {
  const match = value.match(/oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)/i);
  if (!match) throw new Error(`Unsupported CSS color ${value}`);

  const [, lValue, cValue, hValue] = match;
  const lchL = Number(lValue);
  const chroma = Number(cValue);
  const hue = (Number(hValue) * Math.PI) / 180;
  const a = chroma * Math.cos(hue);
  const b = chroma * Math.sin(hue);
  const l = (lchL + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lchL - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lchL - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];

  return linear.map((channel) => {
    const normalized =
      channel <= 0.0031308
        ? 12.92 * channel
        : 1.055 * channel ** (1 / 2.4) - 0.055;
    return Math.min(1, Math.max(0, normalized));
  });
}

function luminance(color: string) {
  const [red, green, blue] = toLinearSrgb(color).map((channel) =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrastRatio(foreground: string, background: string) {
  const light = Math.max(luminance(foreground), luminance(background));
  const dark = Math.min(luminance(foreground), luminance(background));
  return (light + 0.05) / (dark + 0.05);
}

const textPairs: Array<[string, string]> = [
  ["foreground", "background"],
  ["card-foreground", "card"],
  ["popover-foreground", "popover"],
  ["primary-foreground", "primary"],
  ["secondary-foreground", "secondary"],
  ["accent-foreground", "accent"],
  ["muted-foreground", "background"],
  ["sidebar-foreground", "sidebar"],
  ["sidebar-primary-foreground", "sidebar-primary"],
  ["sidebar-accent-foreground", "sidebar-accent"],
];

describe("b0 semantic theme contrast", () => {
  it.each([":root", ".dark"])(
    "keeps normal text pairs at WCAG AA in %s",
    (selector) => {
      const tokens = readOklchTokens(selector);
      const ratios = textPairs.map(([foreground, background]) => {
        const fg = tokens.get(foreground);
        const bg = tokens.get(background);
        expect(fg, `${selector} --${foreground}`).toBeDefined();
        expect(bg, `${selector} --${background}`).toBeDefined();
        return [foreground, background, contrastRatio(fg!, bg!)] as const;
      });

      for (const [foreground, background, ratio] of ratios) {
        expect(
          ratio,
          `${selector}: --${foreground} on --${background}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    },
  );
});
