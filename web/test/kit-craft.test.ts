import { readFileSync } from "node:fs";

import { describe, expect, test } from "bun:test";

const WEB_DIR = `${import.meta.dir}/..`;
const THEME = "src/styles/app.css";
const SCROLL_SHADOW = "src/ui/kit/ScrollShadow.css";

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "");
}

function readFiles(paths: string[]): Map<string, string> {
  return new Map(
    paths.map((path) => [path, readFileSync(`${WEB_DIR}/${path}`, "utf8")]),
  );
}

const kitPaths = [
  ...new Bun.Glob("src/ui/kit/*.css").scanSync({ cwd: WEB_DIR }),
].sort();
const kitCss = readFiles(kitPaths);
const themeSource = stripComments(readFileSync(`${WEB_DIR}/${THEME}`, "utf8"));

function lineNumber(source: string, index: number): number {
  return source.slice(0, index).split("\n").length;
}

function extractLayerBase(source: string): string {
  const start = source.indexOf("@layer base");
  if (start === -1) return "";
  const open = source.indexOf("{", start);
  if (open === -1) return "";
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  return "";
}

describe("kit craft guardrails", () => {
  test("kit CSS uses zero raw hex/rgb/rgba/hsl/oklch colors (except #000 mask gradients in ScrollShadow.css)", () => {
    const colorPattern =
      /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b|\b(?:rgba?|hsla?|oklch)\s*\(/g;
    const violations: string[] = [];
    for (const [path, raw] of kitCss) {
      const source = stripComments(raw);
      const masked =
        path === SCROLL_SHADOW
          ? source.replace(/mask-image\s*:[\s\S]*?;/g, (block) =>
              block.replace(/#000\b/g, "MASK_BLACK"),
            )
          : source;
      for (const match of masked.matchAll(colorPattern)) {
        violations.push(
          `${path}:${lineNumber(masked, match.index ?? 0)}: raw color "${match[0]}"`,
        );
      }
    }
    expect(violations).toEqual([]);
  });

  test("kit CSS has zero raw font-size: Npx literals", () => {
    const violations: string[] = [];
    for (const [path, raw] of kitCss) {
      const source = stripComments(raw);
      for (const match of source.matchAll(
        /font-size\s*:\s*\d+(?:\.\d+)?px\b/g,
      )) {
        violations.push(
          `${path}:${lineNumber(source, match.index ?? 0)}: ${match[0]}`,
        );
      }
    }
    expect(violations).toEqual([]);
  });

  test("kit CSS has zero raw border-radius: Npx literals (except 0, 50%, 9999px)", () => {
    const violations: string[] = [];
    for (const [path, raw] of kitCss) {
      const source = stripComments(raw);
      for (const match of source.matchAll(
        /border-(?:[\w-]+-)?radius\s*:\s*([^;]+);/g,
      )) {
        const value = (match[1] ?? "").trim();
        if (
          value === "0" ||
          value === "50%" ||
          value === "9999px" ||
          value === "inherit" ||
          value.includes("var(--radius-")
        ) {
          continue;
        }
        violations.push(
          `${path}:${lineNumber(source, match.index ?? 0)}: border-radius: ${value}`,
        );
      }
    }
    expect(violations).toEqual([]);
  });

  test("kit CSS has zero font-weight: bold/bolder and zero font-style: italic", () => {
    const violations: string[] = [];
    for (const [path, raw] of kitCss) {
      const source = stripComments(raw);
      for (const match of source.matchAll(
        /font-weight\s*:\s*(?:bold|bolder)\b|font-style\s*:\s*italic\b/gi,
      )) {
        violations.push(
          `${path}:${lineNumber(source, match.index ?? 0)}: ${match[0]}`,
        );
      }
    }
    expect(violations).toEqual([]);
  });

  test("kit CSS has zero transition: all declarations", () => {
    const violations: string[] = [];
    for (const [path, raw] of kitCss) {
      const source = stripComments(raw);
      for (const match of source.matchAll(
        /transition(?:-property)?\s*:[^;]*\ball\b/g,
      )) {
        violations.push(
          `${path}:${lineNumber(source, match.index ?? 0)}: ${match[0]}`,
        );
      }
    }
    expect(violations).toEqual([]);
  });

  test("type scale omits --text-sm across app.css and kit CSS", () => {
    const violations: string[] = [];
    if (/--text-sm\b/.test(themeSource)) {
      violations.push(`${THEME}: contains --text-sm`);
    }
    for (const [path, raw] of kitCss) {
      if (/--text-sm\b/.test(stripComments(raw))) {
        violations.push(`${path}: references --text-sm`);
      }
    }
    expect(violations).toEqual([]);
  });

  test("all --duration-* tokens and kit CSS transition durations are <= 300ms", () => {
    const violations: string[] = [];
    const toMs = (amount: number, unit: string) =>
      unit === "s" ? amount * 1000 : amount;
    for (const match of themeSource.matchAll(
      /(--duration-[\w-]+)\s*:\s*([\d.]+)(m?s)\s*;/g,
    )) {
      const name = match[1] ?? "";
      const ms = toMs(Number(match[2]), match[3] ?? "ms");
      if (ms > 300) {
        violations.push(`${THEME}: ${name} is ${ms}ms (> 300ms)`);
      }
    }
    for (const [path, raw] of kitCss) {
      const source = stripComments(raw);
      for (const decl of source.matchAll(
        /\btransition(?:-duration)?\s*:\s*([^;]+);/g,
      )) {
        const value = decl[1] ?? "";
        for (const dur of value.matchAll(/\b([\d.]+)(m?s)\b/g)) {
          const ms = toMs(Number(dur[1]), dur[2] ?? "ms");
          if (ms > 300) {
            violations.push(
              `${path}:${lineNumber(source, decl.index ?? 0)}: transition duration ${dur[0]} (> 300ms)`,
            );
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });

  test("app.css and kit CSS contain zero overflow-wrap: anywhere", () => {
    const violations: string[] = [];
    if (/overflow-wrap\s*:\s*anywhere\b/.test(themeSource)) {
      violations.push(`${THEME}: overflow-wrap: anywhere`);
    }
    for (const [path, raw] of kitCss) {
      if (/overflow-wrap\s*:\s*anywhere\b/.test(stripComments(raw))) {
        violations.push(`${path}: overflow-wrap: anywhere`);
      }
    }
    expect(violations).toEqual([]);
  });

  test("app.css @layer base contains zero !important overrides", () => {
    const baseBody = extractLayerBase(themeSource);
    expect(baseBody.length).toBeGreaterThan(0);
    expect(baseBody).not.toMatch(/!important/);
  });

  test("kit CSS respects semantic token roles (no fg tokens on borders or backgrounds)", () => {
    const violations: string[] = [];
    for (const [path, raw] of kitCss) {
      const source = stripComments(raw);
      for (const match of source.matchAll(
        /\b(border(?:-[a-z-]+)?|background(?:-color)?)\s*:\s*([^;]+);/g,
      )) {
        const prop = match[1] ?? "";
        const val = match[2] ?? "";
        if (val.includes("var(--color-fg")) {
          violations.push(
            `${path}:${lineNumber(source, match.index ?? 0)}: ${prop} uses fg token (${val.trim()})`,
          );
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
