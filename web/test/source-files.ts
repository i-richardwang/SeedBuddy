import { readFileSync } from "node:fs";

export const WEB_DIR = `${import.meta.dir}/..`;

export function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "");
}

export function readFiles(paths: string[]): Map<string, string> {
  return new Map(
    paths.map((path) => [path, readFileSync(`${WEB_DIR}/${path}`, "utf8")]),
  );
}

export function sourcePaths(pattern: string): string[] {
  return [...new Bun.Glob(pattern).scanSync({ cwd: WEB_DIR })]
    .filter(
      (path) =>
        !path.startsWith("src/paraglide/") && path !== "src/routeTree.gen.ts",
    )
    .sort();
}

export function cssBlocks(
  source: string,
): { selector: string; body: string }[] {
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
