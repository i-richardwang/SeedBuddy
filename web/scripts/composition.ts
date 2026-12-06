import { parse } from "@babel/parser";
import traverse from "@babel/traverse";

const RULES = "docs/interface.md";

// Viewport drawing components exempt from inline-style and typography rules.
const DRAWING_FILES = new Set([
  "src/features/annotation/box-layers.tsx",
  "src/ui/viewport/ImageViewport.tsx",
]);

const STOCK_BREAKPOINTS = new Set(["sm", "md", "lg", "xl", "2xl"]);

const TYPE =
  /^(text-(xs|sm|base|lg|xl|[2-9]xl|fg(-\w+)?)|font-(thin|light|normal|medium|semibold|bold|extrabold|black))$/;

function composes(file: string): boolean {
  return (
    /^src\/(features|routes|ui)\/.*\.tsx?$/.test(file) &&
    !file.startsWith("src/ui/kit/") &&
    !/\.test\.tsx?$/.test(file)
  );
}

function classViolation(token: string, drawing: boolean): string | null {
  const segments = token.split(":");
  const utility = (segments.pop() ?? "").replace(/^!?-?/, "");
  for (const variant of segments) {
    if (STOCK_BREAKPOINTS.has(variant.replace(/^max-/, "")))
      return `\`${token}\` uses a stock breakpoint; the layout widths are \`mobile:\` and \`laptop:\` (${RULES}, Tokens and the page environment)`;
  }
  if (!drawing && TYPE.test(utility))
    return `\`${token}\` sets type; take its size, weight and color from \`Text\` (${RULES}, Composition)`;
  if (/^(rounded|shadow)(-|$)/.test(utility))
    return `\`${token}\` draws a surface; take it from a kit component (${RULES}, Composition)`;
  if (/\[[^\]]*(\dpx|#)/.test(utility))
    return `\`${token}\` writes a raw length or color; use a token (${RULES}, Tokens and the page environment)`;
  return null;
}

function classViolations(text: string, drawing: boolean): string[] {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => classViolation(token, drawing))
    .filter((message): message is string => message !== null);
}

export function checkComposition(
  sources: ReadonlyMap<string, string>,
): string[] {
  const errors: string[] = [];
  for (const [file, source] of sources) {
    if (!composes(file)) continue;
    const drawing = DRAWING_FILES.has(file);
    const report = (line: number | undefined, message: string) =>
      errors.push(`${file}:${line ?? 0}: ${message}`);
    const tree = parse(source, {
      sourceType: "module",
      plugins: ["typescript", "jsx"],
    });
    traverse(tree, {
      ImportDeclaration(ref) {
        if (ref.node.source.value.startsWith("@base-ui/react"))
          report(
            ref.node.loc?.start.line,
            `imports ${ref.node.source.value}; controls come from src/ui/kit (${RULES}, Composition)`,
          );
      },
      StringLiteral(ref) {
        if (ref.parentPath.isImportDeclaration()) return;
        for (const message of classViolations(ref.node.value, drawing))
          report(ref.node.loc?.start.line, message);
      },
      TemplateElement(ref) {
        for (const message of classViolations(
          ref.node.value.cooked ?? "",
          drawing,
        ))
          report(ref.node.loc?.start.line, message);
      },
      JSXAttribute(ref) {
        const { name, value } = ref.node;
        if (name.type !== "JSXIdentifier") return;
        if (name.name === "style" && value && !drawing)
          report(
            ref.node.loc?.start.line,
            `inline style outside a drawing; choose a component's size or variant, or a utility (${RULES}, Composition)`,
          );
        if (
          name.name === "empty" &&
          ref.parentPath.isJSXOpeningElement() &&
          ref.parentPath.node.name.type === "JSXIdentifier" &&
          ref.parentPath.node.name.name === "Table" &&
          value?.type === "JSXExpressionContainer" &&
          (value.expression.type === "JSXElement" ||
            value.expression.type === "JSXFragment")
        ) {
          report(
            ref.node.loc?.start.line,
            `unconditional JSX in \`Table\` \`empty\` always hides table rows; pass \`empty\` only when empty (e.g. \`rows.length === 0 ? <Empty ... /> : undefined\`) (${RULES}, Composition)`,
          );
        }
      },
    });
  }
  return errors;
}
