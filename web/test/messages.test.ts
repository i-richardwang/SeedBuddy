import { readdirSync } from "node:fs";

import { expect, test } from "bun:test";
import { parse } from "@babel/parser";
import traverse from "@babel/traverse";

import { readFiles, sourcePaths, WEB_DIR } from "./source-files";

const MESSAGES_DIR = `${WEB_DIR}/messages`;
const LOCALES = ["en", "zh-CN"] as const;
const sources = readFiles(sourcePaths("src/**/*.{ts,tsx}"));

const modules = readdirSync(MESSAGES_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

async function messageKeys(module: string, locale: string): Promise<string[]> {
  const bundle: Record<string, unknown> = await Bun.file(
    `${MESSAGES_DIR}/${module}/${locale}.json`,
  ).json();
  return Object.keys(bundle).filter((key) => key !== "$schema");
}

test("every module speaks every locale with the same keys", async () => {
  for (const module of modules) {
    const [base, ...others] = await Promise.all(
      LOCALES.map((locale) => messageKeys(module, locale)),
    );
    for (const keys of others) {
      expect(new Set(keys)).toEqual(new Set(base));
    }
  }
});

test("every module formats the same inputs with : number across locales", async () => {
  const numberInputs = (entry: unknown): string[] => {
    if (!Array.isArray(entry)) return [];
    const inputs = new Set<string>();
    for (const variant of entry) {
      if (!variant || typeof variant !== "object") continue;
      const declarations = (variant as { declarations?: unknown }).declarations;
      if (!Array.isArray(declarations)) continue;
      for (const declaration of declarations) {
        if (typeof declaration !== "string") continue;
        const match = /^local\s+\w+\s*=\s*(\w+)\s*:\s*number$/.exec(
          declaration.trim(),
        );
        if (match?.[1]) inputs.add(match[1]);
      }
    }
    return [...inputs].sort();
  };

  for (const module of modules) {
    const [base, ...others] = await Promise.all(
      LOCALES.map((locale): Promise<Record<string, unknown>> =>
        Bun.file(`${MESSAGES_DIR}/${module}/${locale}.json`).json(),
      ),
    );
    for (const [key, value] of Object.entries(base ?? {})) {
      if (key === "$schema") continue;
      const expected = numberInputs(value);
      for (const [index, bundle] of others.entries()) {
        expect(
          numberInputs(bundle?.[key]),
          `${module}.${key} (${LOCALES[index + 1]})`,
        ).toEqual(expected);
      }
    }
  }
});

test("every message key is unique and called from a source file", async () => {
  const called = new Set(
    [...sources.values()].flatMap((source) =>
      [...source.matchAll(/\bm\.([a-z0-9_]+)/g)].map((match) => match[1]),
    ),
  );
  const seen = new Set<string>();
  for (const module of modules) {
    for (const key of await messageKeys(module, "en")) {
      expect(seen.has(key)).toBe(false);
      seen.add(key);
      expect(called.has(key)).toBe(true);
    }
  }
});

test("message keys are sorted in every locale", async () => {
  for (const module of modules) {
    for (const locale of LOCALES) {
      const keys = await messageKeys(module, locale);
      expect(keys).toEqual([...keys].sort());
    }
  }
});

test("each English text has one key across all modules", async () => {
  const texts = new Map<string, string>();
  for (const module of modules) {
    const bundle: Record<string, unknown> = await Bun.file(
      `${MESSAGES_DIR}/${module}/en.json`,
    ).json();
    for (const [key, value] of Object.entries(bundle)) {
      if (key === "$schema") continue;
      const text = JSON.stringify(value);
      expect(
        texts.get(text),
        `${module}: ${key} duplicates ${texts.get(text)}`,
      ).toBeUndefined();
      texts.set(text, key);
    }
  }
});

test("image, sample and photo counts use localized numbers and singular English grammar", async () => {
  const { m } = await import("../src/paraglide/messages");
  const en = { locale: "en" } as const;
  const zh = { locale: "zh-CN" } as const;
  expect<string>(m.corpus_sample_count({ count: 1 }, en)).toBe("1 sample");
  expect<string>(m.corpus_sample_count({ count: 1234 }, en)).toBe(
    "1,234 samples",
  );
  expect<string>(m.corpus_sample_count({ count: 1234 }, zh)).toBe(
    "1,234 个样本",
  );
  expect<string>(m.versions_image_count({ count: 1 }, en)).toBe("1 image");
  expect<string>(m.versions_image_count({ count: 1234 }, en)).toBe(
    "1,234 images",
  );
  expect<string>(m.versions_image_count({ count: 1234 }, zh)).toContain(
    "1,234",
  );
  expect<string>(m.observation_record_count({ count: 1 }, en)).not.toContain(
    "photos",
  );
  expect<string>(m.corpus_hero_images({ count: 1 }, en)).toBe("1 image in all");
  expect<string>(m.version_dialog_failed({ count: 1 }, en)).toContain(
    "image could not be read and is",
  );
  expect(
    m.version_dialog_validation_images({ count: 1, hasCurrent: "no" }, en),
  ).toContain("1 confirmed validation image");
  expect(
    m.version_dialog_validation_images({ count: 2, hasCurrent: "yes" }, en),
  ).toContain("2 confirmed validation images");
  expect(
    m.version_dialog_validation_images({ count: 2, hasCurrent: "yes" }, en),
  ).not.toContain("never trained");
});

// Props and options that name a dialog, a confirm button or a tooltip. A command's trailing ellipsis means "opens more",
// so it belongs on the menu item, never on the surface it opens.
const ELLIPSIS_FREE = new Set(["title", "confirmLabel", "okText"]);

function texts(value: unknown): string[] {
  if (typeof value === "string") return [value.trim()];
  if (Array.isArray(value)) return value.flatMap(texts);
  if (value && typeof value === "object")
    return Object.values(value).flatMap(texts);
  return [];
}

const endsWithEllipsis = (text: string) => /(?:…|\.\.\.)$/.test(text);

// Progress reports ("Uploading…", "Saving…") open nothing: they lead with a present participle and may label busy buttons.
const reportsProgress = (english: string[]) =>
  english.length > 0 &&
  english.every((text) => /^\p{Lu}\p{Ll}*ing\b/u.test(text));

/** Keys whose English or Chinese text ends with an ellipsis, minus progress reports. */
async function commandEllipsisKeys(): Promise<Set<string>> {
  const keys = new Set<string>();
  for (const module of modules) {
    const [en, zh] = await Promise.all(
      LOCALES.map((locale): Promise<Record<string, unknown>> =>
        Bun.file(`${MESSAGES_DIR}/${module}/${locale}.json`).json(),
      ),
    );
    for (const key of Object.keys(en ?? {})) {
      if (key === "$schema") continue;
      const english = texts(en?.[key]);
      const ellipsis = [...english, ...texts(zh?.[key])].some(endsWithEllipsis);
      if (ellipsis && !reportsProgress(english)) keys.add(key);
    }
  }
  return keys;
}

/** Reports every `m.<key>()` with an ellipsis key reaching a title, confirmLabel or okText, as a JSX prop or an object option. */
function ellipsisLeaks(
  sources: ReadonlyMap<string, string>,
  keys: ReadonlySet<string>,
): string[] {
  const leaks: string[] = [];
  for (const [path, source] of sources) {
    const tree = parse(source, {
      sourceType: "module",
      plugins: ["typescript", "jsx"],
    });
    traverse(tree, {
      CallExpression(ref) {
        const { callee } = ref.node;
        if (
          callee.type !== "MemberExpression" ||
          callee.object.type !== "Identifier" ||
          callee.object.name !== "m" ||
          callee.property.type !== "Identifier" ||
          !keys.has(callee.property.name)
        )
          return;
        // Walk up to the nearest prop or option; a JSX element or function on the way owns the call instead.
        const owner = ref.findParent(
          (parent) =>
            parent.isJSXAttribute() ||
            parent.isObjectProperty() ||
            parent.isJSXElement() ||
            parent.isFunction(),
        );
        if (!owner) return;
        const name = owner.isJSXAttribute()
          ? owner.node.name.type === "JSXIdentifier"
            ? owner.node.name.name
            : ""
          : owner.isObjectProperty() && owner.node.key.type === "Identifier"
            ? owner.node.key.name
            : "";
        if (ELLIPSIS_FREE.has(name))
          leaks.push(
            `${path}:${ref.node.loc?.start.line ?? 0}: ${name} uses m.${callee.property.name}(), which ends with an ellipsis`,
          );
      },
    });
  }
  return leaks;
}

test("command ellipses are told apart from progress reports", async () => {
  const keys = await commandEllipsisKeys();
  expect(keys.has("experiment_menu_delete")).toBe(true);
  expect(keys.has("exp_version_settings")).toBe(true);
  expect(keys.has("observation_photos_uploading")).toBe(false);
  expect(reportsProgress(["Validating model bundle…"])).toBe(true);
  expect(reportsProgress(["Settings…"])).toBe(false);
});

test("no command ending with an ellipsis names a dialog, confirm button or tooltip", async () => {
  const keys = await commandEllipsisKeys();
  expect(keys.size).toBeGreaterThan(0);
  expect(ellipsisLeaks(sources, keys)).toEqual([]);
});

test("the ellipsis check follows the AST through earlier arrows, confirm() options and conditionals", () => {
  const keys = new Set(["thing_menu_rename"]);
  const fixture = new Map([
    [
      "src/features/fixture.tsx",
      [
        "const a = <Drawer onClose={() => close()} title={m.thing_menu_rename()} />;",
        "confirm({ onConfirm: () => run(), confirmLabel: busy ? m.x() : m.thing_menu_rename() });",
        "const b = <MenuItem label={m.thing_menu_rename()} onClick={() => open()} />;",
        "const c = <Modal title={<Trans label={m.thing_menu_rename()} />} okText={m.save()} />;",
      ].join("\n"),
    ],
  ]);
  expect(ellipsisLeaks(fixture, keys)).toEqual([
    "src/features/fixture.tsx:1: title uses m.thing_menu_rename(), which ends with an ellipsis",
    "src/features/fixture.tsx:2: confirmLabel uses m.thing_menu_rename(), which ends with an ellipsis",
  ]);
});
