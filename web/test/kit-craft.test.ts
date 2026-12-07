import { describe, expect, test } from "bun:test";
import { parse } from "@babel/parser";
import traverse, { type NodePath } from "@babel/traverse";
import type { JSXElement } from "@babel/types";

import {
  cssBlocks,
  readFiles,
  sourcePaths,
  stripComments,
} from "./source-files";

const THEME = "src/styles/app.css";
const SCROLL_SHADOW = "src/ui/kit/ScrollShadow.css";

const kitCss = readFiles(sourcePaths("src/ui/kit/*.css"));
const themeSource = stripComments(readFiles([THEME]).get(THEME)!);
const components = readFiles(
  sourcePaths("src/**/*.tsx").filter((path) => !path.endsWith(".test.tsx")),
);

function lineNumber(source: string, index: number): number {
  return source.slice(0, index).split("\n").length;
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

  test("motion tokens and kit transitions stay within 300 ms", () => {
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
        for (const dur of value.matchAll(/(?:^|[^\w.])(\d*\.?\d+)(m?s)\b/g)) {
          const ms = toMs(Number(dur[1]), dur[2] ?? "ms");
          if (ms > 300) {
            violations.push(
              `${path}:${lineNumber(source, decl.index ?? 0)}: transition duration ${dur[1]}${dur[2]} (> 300ms)`,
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
    const baseBody =
      cssBlocks(themeSource).find((block) => block.selector === "@layer base")
        ?.body ?? "";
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

  test("every component follows the 4px spacing grid", () => {
    expect(offGridSpacing(components)).toEqual([]);
  });

  test("the spacing check reads numeric props and class tokens, not prose", () => {
    const fixture = new Map([
      [
        "src/features/fixture.tsx",
        [
          'const a = <Flexbox gap={6} padding={8} className="gap-1.5 mt-2" />;',
          'const b = <Flexbox gap={12} className="sm:px-0.5 p-4" />;',
          'const c = <Text>{"Spend 2.5 hours"}</Text>;',
        ].join("\n"),
      ],
    ]);
    expect(offGridSpacing(fixture)).toEqual([
      'src/features/fixture.tsx:1: off-4px spacing "gap={6}"',
      'src/features/fixture.tsx:1: off-4px spacing "gap-1.5"',
      'src/features/fixture.tsx:2: off-4px spacing "sm:px-0.5"',
    ]);
  });

  test("no Form.Group renders inside a WorkbenchSection", () => {
    expect(formGroupsInWorkbenchSections(components)).toEqual([]);
  });

  test("the Form.Group check follows JSX ancestry, not file order", () => {
    const fixture = new Map([
      [
        "src/features/fixture.tsx",
        [
          "const siblings = (",
          "  <>",
          "    <WorkbenchSection title={a}>{b}</WorkbenchSection>",
          "    <Form.Group title={c}>{d}</Form.Group>",
          "  </>",
          ");",
          "const nested = (",
          "  <WorkbenchSection title={a}>",
          "    <div>",
          "      <Form.Group title={c}>{d}</Form.Group>",
          "    </div>",
          "  </WorkbenchSection>",
          ");",
        ].join("\n"),
      ],
    ]);
    expect(formGroupsInWorkbenchSections(fixture)).toEqual([
      "src/features/fixture.tsx:10: Form.Group nested inside WorkbenchSection (use WorkbenchSection collapsible)",
    ]);
  });
});

function syntax(source: string) {
  return parse(source, {
    sourceType: "module",
    plugins: ["typescript", "jsx"],
  });
}

// The toolbar's 2px gap is the kit's one sub-grid gap: it keeps icon buttons reading as one group.
const SUB_GRID_ALLOWED = new Set(["src/ui/kit/Toolbar.tsx:gap={2}"]);
const SPACING_PROPS = new Set(["gap", "padding"]);
const OFF_GRID_UTILITY =
  /^(?:[\w-]+:)*-?(?:gap(?:-[xy])?|p[xytrblse]?|m[xytrblse]?|space-[xy])-\d*\.5$/;

function offGridSpacing(sources: ReadonlyMap<string, string>): string[] {
  const violations: string[] = [];
  for (const [path, source] of sources) {
    const report = (line: number | undefined, found: string) => {
      if (SUB_GRID_ALLOWED.has(`${path}:${found}`)) return;
      violations.push(`${path}:${line ?? 0}: off-4px spacing "${found}"`);
    };
    const classTokens = (text: string, line: number | undefined) => {
      for (const token of text.split(/\s+/)) {
        if (OFF_GRID_UTILITY.test(token)) report(line, token);
      }
    };
    traverse(syntax(source), {
      JSXAttribute(ref) {
        const { name, value } = ref.node;
        if (name.type !== "JSXIdentifier" || !SPACING_PROPS.has(name.name))
          return;
        if (
          value?.type === "JSXExpressionContainer" &&
          value.expression.type === "NumericLiteral" &&
          value.expression.value % 4 !== 0
        )
          report(
            ref.node.loc?.start.line,
            `${name.name}={${value.expression.value}}`,
          );
      },
      StringLiteral(ref) {
        if (ref.parentPath.isImportDeclaration()) return;
        classTokens(ref.node.value, ref.node.loc?.start.line);
      },
      TemplateElement(ref) {
        classTokens(ref.node.value.cooked ?? "", ref.node.loc?.start.line);
      },
    });
  }
  return violations;
}

function elementName(element: JSXElement): string {
  const name = element.openingElement.name;
  if (name.type === "JSXIdentifier") return name.name;
  if (
    name.type === "JSXMemberExpression" &&
    name.object.type === "JSXIdentifier"
  )
    return `${name.object.name}.${name.property.name}`;
  return "";
}

function formGroupsInWorkbenchSections(
  sources: ReadonlyMap<string, string>,
): string[] {
  const violations: string[] = [];
  for (const [path, source] of sources) {
    traverse(syntax(source), {
      JSXElement(ref) {
        if (elementName(ref.node) !== "Form.Group") return;
        const section = ref.findParent(
          (parent: NodePath) =>
            parent.isJSXElement() &&
            elementName(parent.node) === "WorkbenchSection",
        );
        if (section)
          violations.push(
            `${path}:${ref.node.loc?.start.line ?? 0}: Form.Group nested inside WorkbenchSection (use WorkbenchSection collapsible)`,
          );
      },
    });
  }
  return violations;
}
