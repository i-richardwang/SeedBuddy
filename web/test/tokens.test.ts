import { readFileSync } from "node:fs";

import { describe, expect, test } from "bun:test";

const WEB_DIR = `${import.meta.dir}/..`;
const THEME = "src/styles/app.css";

// Runtime CSS custom properties injected by Base UI.
const BASE_UI_PROPERTIES = new Set([
  "--active-tab-left",
  "--active-tab-right",
  "--active-tab-width",
  "--anchor-width",
  "--available-height",
  "--available-width",
  "--collapsible-panel-height",
  "--popup-height",
  "--popup-width",
  "--positioner-height",
  "--positioner-width",
  "--transform-origin",
  "--toast-frontmost-height",
  "--toast-height",
  "--toast-index",
  "--toast-offset-y",
  "--toast-swipe-movement-x",
  "--toast-swipe-movement-y",
]);

// Tokens intentionally identical in light and dark themes.
const SCHEME_INDEPENDENT = new Set([
  "--color-brand-fg",
  "--color-on-error",
  "--color-selection",
  "--color-spotlight-fg",
]);

const COLOR_UTILITIES = [
  "bg",
  "text",
  "border",
  "border-[xytrblse]",
  "outline",
  "ring",
  "ring-offset",
  "inset-ring",
  "divide",
  "fill",
  "stroke",
  "from",
  "via",
  "to",
  "accent",
  "caret",
  "decoration",
  "placeholder",
  "shadow",
  "inset-shadow",
];

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "");
}

function read(paths: string[]): Map<string, string> {
  return new Map(
    paths.map((path) => [path, readFileSync(`${WEB_DIR}/${path}`, "utf8")]),
  );
}

function glob(pattern: string): string[] {
  return [...new Bun.Glob(pattern).scanSync({ cwd: WEB_DIR })]
    .filter(
      (path) =>
        !path.startsWith("src/paraglide/") && path !== "src/routeTree.gen.ts",
    )
    .sort();
}

const css = read([THEME, ...glob("src/ui/kit/*.css")]);
const scripts = read(glob("src/**/*.{ts,tsx}"));
const theme = stripComments(css.get(THEME) ?? "");

function blocks(source: string): { selector: string; body: string }[] {
  const found: { selector: string; body: string }[] = [];
  let depth = 0;
  let start = 0;
  let open = 0;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === "{") {
      if (depth === 0) open = index;
      depth++;
    } else if (char === "}") {
      depth--;
      if (depth === 0) {
        found.push({
          selector: source.slice(start, open).split(";").pop()?.trim() ?? "",
          body: source.slice(open + 1, index),
        });
        start = index + 1;
      }
    } else if (char === ";" && depth === 0) {
      start = index + 1;
    }
  }
  return found;
}

// Skips Tailwind wildcard resets (e.g. --color-*: initial).
function declarations(body: string): Map<string, string> {
  return new Map(
    [...body.matchAll(/(--[\w-]+)\s*:\s*([^;]*);/g)].map(
      ([, name, value]) => [name ?? "", (value ?? "").trim()] as const,
    ),
  );
}

const themeBlocks = blocks(theme);
const light = new Map<string, string>();
const dark = new Map<string, string>();
for (const { selector, body } of themeBlocks) {
  if (/^@theme\b/.test(selector) || selector === ":root") {
    for (const [name, value] of declarations(body)) light.set(name, value);
  } else if (selector === ".dark") {
    for (const [name, value] of declarations(body)) dark.set(name, value);
  }
}

function varReads(): Map<string, Set<string>> {
  const reads = new Map<string, Set<string>>();
  for (const [path, source] of [...css, ...scripts]) {
    for (const [, name] of stripComments(source).matchAll(
      /var\(\s*(--[\w-]+)/g,
    )) {
      const files = reads.get(name ?? "") ?? new Set<string>();
      files.add(path);
      reads.set(name ?? "", files);
    }
  }
  return reads;
}

function scriptLiterals(source: string): Set<string> {
  return new Set(
    [...source.matchAll(/["'`](--[\w-]+)["'`]/g)].map(([, name]) => name ?? ""),
  );
}

const classText = [
  ...[...scripts.values()].map(stripComments),
  ...[...css.values()].map(
    (source) =>
      stripComments(source)
        .match(/@(apply|variant)[^;{]*/g)
        ?.join("\n") ?? "",
  ),
].join("\n");

function utilityUsed(prefixes: string[], name: string): boolean {
  const pattern = new RegExp(
    `(?<![\\w-])(?:${prefixes.join("|")})-${name}(?:/[\\w.]+)?(?![\\w-])`,
  );
  return pattern.test(classText);
}

function readByUtility(token: string): boolean {
  const match =
    /^--(color|text|radius|breakpoint|ease|animate|font)-(.+)$/.exec(token);
  if (!match) return false;
  const [, namespace, name = ""] = match;
  switch (namespace) {
    case "color":
      return utilityUsed(COLOR_UTILITIES, name);
    case "text": {
      const size = name.replace(/--line-height$/, "");
      return utilityUsed(["text"], size);
    }
    case "radius":
      return utilityUsed(["rounded", "rounded-[trblse]{1,2}"], name);
    case "breakpoint":
      return new RegExp(
        `(?<![\\w-])(?:max-)?${name}:|@variant (?:max-)?${name}\\b`,
      ).test(classText);
    case "ease":
      return utilityUsed(["ease"], name);
    case "animate":
      return utilityUsed(["animate"], name);
    case "font":
      return utilityUsed(["font"], name);
    default:
      return false;
  }
}

describe("tokens", () => {
  test("the theme declares tokens in the blocks this test reads", () => {
    expect(light.has("--color-fg")).toBe(true);
    expect(light.has("--elevation-md")).toBe(true);
    expect(dark.has("--color-fg")).toBe(true);
  });

  test("every token in app.css is read by a variable, a script or a utility", () => {
    const reads = varReads();
    const literals = new Set(
      [...scripts.values()].flatMap((source) => [...scriptLiterals(source)]),
    );
    const unread = [...light.keys()].filter(
      (token) =>
        !reads.has(token) && !literals.has(token) && !readByUtility(token),
    );
    expect(unread).toEqual([]);
  });

  test("every variable a component declares is read", () => {
    const reads = varReads();
    const unread: string[] = [];
    for (const [path, source] of css) {
      if (path === THEME) continue;
      for (const { body } of blocks(stripComments(source))) {
        for (const name of declarations(body).keys()) {
          if (!reads.has(name)) unread.push(`${path}: ${name}`);
        }
      }
    }
    expect(unread).toEqual([]);
  });

  test("every variable read is declared", () => {
    const declaredIn = new Map<string, Set<string>>();
    const declare = (name: string, path: string) => {
      const files = declaredIn.get(name) ?? new Set<string>();
      files.add(path);
      declaredIn.set(name, files);
    };
    for (const [path, source] of css) {
      for (const [, name] of stripComments(source).matchAll(
        /(--[\w-]+)\s*:/g,
      )) {
        declare(name ?? "", path);
      }
    }
    for (const [path, source] of scripts) {
      for (const name of scriptLiterals(source)) {
        if (name.startsWith("--ui-")) declare(name, path);
      }
    }
    const component = (path: string) =>
      /^src\/ui\/kit\/(\w+)\.(css|tsx)$/.exec(path)?.[1];
    const undeclared: string[] = [];
    for (const [name, files] of varReads()) {
      if (BASE_UI_PROPERTIES.has(name)) continue;
      const owners = declaredIn.get(name);
      for (const path of files) {
        if (!owners) {
          undeclared.push(`${path}: ${name}`);
        } else if (name.startsWith("--ui-")) {
          const reader = component(path);
          const local = [...owners].some(
            (owner) => component(owner) === reader,
          );
          if (!local)
            undeclared.push(`${path}: ${name} belongs to another component`);
        }
      }
    }
    expect(undeclared).toEqual([]);
  });

  test("every color has a dark value or is derived from colors that do", () => {
    const missing = [...light]
      .filter(([token]) => token.startsWith("--color-"))
      .filter(
        ([token, value]) =>
          !dark.has(token) &&
          !SCHEME_INDEPENDENT.has(token) &&
          !value.includes("var(--color-"),
      )
      .map(([token]) => token);
    expect(missing).toEqual([]);
  });

  test("the dark scheme overrides only tokens the light scheme declares", () => {
    expect([...dark.keys()].filter((token) => !light.has(token))).toEqual([]);
  });

  test("token names are written in full, never assembled", () => {
    const assembled = [...scripts].flatMap(([path, source]) =>
      [...source.matchAll(/`--\$\{|--[\w-]*\$\{|["'`]--[\w-]*["'`]\s*\+/g)].map(
        (match) => `${path}: ${match[0]}`,
      ),
    );
    expect(assembled).toEqual([]);
  });

  type RGBA = { r: number; g: number; b: number; a: number };

  const parseColor = (raw: string): RGBA => {
    const value = raw.trim();
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
    if (hex) {
      const digits = hex[1]!;
      const full =
        digits.length === 3
          ? digits
              .split("")
              .map((ch) => ch + ch)
              .join("")
          : digits;
      return {
        r: Number.parseInt(full.slice(0, 2), 16),
        g: Number.parseInt(full.slice(2, 4), 16),
        b: Number.parseInt(full.slice(4, 6), 16),
        a: 1,
      };
    }
    const rgba =
      /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(
        value,
      );
    if (rgba) {
      const alphaRaw = rgba[4];
      const a =
        alphaRaw === undefined
          ? 1
          : alphaRaw.endsWith("%")
            ? Number.parseFloat(alphaRaw) / 100
            : Number.parseFloat(alphaRaw);
      return {
        r: Number.parseFloat(rgba[1]!),
        g: Number.parseFloat(rgba[2]!),
        b: Number.parseFloat(rgba[3]!),
        a,
      };
    }
    throw new Error(`Unsupported color token format: "${raw}"`);
  };

  const compositeOver = (fg: RGBA, bg: RGBA): RGBA => ({
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1,
  });

  const linearChannel = (value: number): number => {
    const s = value / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };

  const luminance = (color: RGBA): number =>
    0.2126 * linearChannel(color.r) +
    0.7152 * linearChannel(color.g) +
    0.0722 * linearChannel(color.b);

  const contrastRatio = (fg: RGBA, bg: RGBA): number => {
    const over = fg.a < 1 ? compositeOver(fg, bg) : fg;
    const l1 = luminance(over);
    const l2 = luminance(bg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };

  const resolveColorToken = (scheme: "light" | "dark", token: string): RGBA => {
    const raw =
      scheme === "dark"
        ? (dark.get(token) ?? light.get(token))
        : light.get(token);
    if (!raw) throw new Error(`Missing ${scheme} token: ${token}`);
    return parseColor(raw);
  };

  test("semantic text and button tokens satisfy WCAG AA contrast in both light and dark themes", () => {
    const textTokens = [
      "--color-fg",
      "--color-fg-secondary",
      "--color-fg-tertiary",
      "--color-success-text",
      "--color-warning-text",
      "--color-error-text",
      "--color-info-text",
    ] as const;

    const tintedPairs = [
      ["--color-success-text", "--color-success-fill"],
      ["--color-warning-text", "--color-warning-fill"],
      ["--color-error-text", "--color-error-bg"],
      ["--color-info-text", "--color-info-fill"],
    ] as const;

    for (const scheme of ["light", "dark"] as const) {
      const container = resolveColorToken(scheme, "--color-container");

      for (const token of textTokens) {
        const ratio = contrastRatio(
          resolveColorToken(scheme, token),
          container,
        );
        expect(
          ratio,
          `${scheme} ${token} on --color-container (${ratio.toFixed(2)}:1)`,
        ).toBeGreaterThanOrEqual(4.5);
      }

      for (const [fgToken, bgToken] of tintedPairs) {
        const surface = compositeOver(
          resolveColorToken(scheme, bgToken),
          container,
        );
        const ratio = contrastRatio(
          resolveColorToken(scheme, fgToken),
          surface,
        );
        expect(
          ratio,
          `${scheme} ${fgToken} on ${bgToken} (${ratio.toFixed(2)}:1)`,
        ).toBeGreaterThanOrEqual(4.5);
      }

      const errorButtonRatio = contrastRatio(
        resolveColorToken(scheme, "--color-on-error"),
        resolveColorToken(scheme, "--color-error"),
      );
      expect(
        errorButtonRatio,
        `${scheme} --color-on-error on --color-error (${errorButtonRatio.toFixed(2)}:1)`,
      ).toBeGreaterThanOrEqual(4.5);

      const spotlightRatio = contrastRatio(
        resolveColorToken(scheme, "--color-spotlight-fg"),
        resolveColorToken(scheme, "--color-spotlight"),
      );
      expect(
        spotlightRatio,
        `${scheme} --color-spotlight-fg on --color-spotlight (${spotlightRatio.toFixed(2)}:1)`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("--color-shadow and overlay masks stay dark in both light and dark themes", () => {
    for (const token of [
      "--color-shadow",
      "--color-mask-modal",
      "--color-mask-drawer",
    ] as const) {
      for (const scheme of ["light", "dark"] as const) {
        expect(
          luminance(resolveColorToken(scheme, token)),
          `${scheme} ${token} should be dark`,
        ).toBeLessThan(0.05);
      }
    }
  });
});
