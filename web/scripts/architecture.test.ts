import { expect, test } from "bun:test";

import { checkArchitecture } from "./architecture";

test("dependency extraction ignores prose and checks type, static and dynamic imports", () => {
  const source = `// import { hidden } from "ignored";
 const example = 'import("also-ignored")';
 import type { Image } from "./images"; export { Image } from "./images"; export * from "./workers"; type Result = import("./results").Result; const load = () => import("./runtime");`;
  const errors = checkArchitecture(
    new Map([["src/server/agent/check.ts", source]]),
  );
  for (const name of ["images", "workers", "results", "runtime"])
    expect(errors.join("\n")).toContain(name);
  expect(errors.join("\n")).not.toContain("ignored");
});

test("business modules expose public operations, while tests may inspect internals", () => {
  const sources = new Map([
    ["src/server/images/public.ts", 'export { store } from "./store";'],
    ["src/server/images/store.ts", "export const store = () => {};"],
    [
      "src/server/corpus/corpus.ts",
      'import { store } from "../images/public";',
    ],
    [
      "src/server/corpus/corpus.test.ts",
      'import { store } from "../images/store";',
    ],
  ]);
  expect(checkArchitecture(sources)).toEqual([]);
  sources.set(
    "src/server/corpus/corpus.ts",
    'import { store } from "../images/store";',
  );
  expect(checkArchitecture(sources).join("\n")).toContain(
    "public.ts instead of its internals",
  );
});

test("page queries may compose training and corpus, but corpus must not depend back on training", () => {
  const sources = new Map([
    [
      "src/server/queries/overview.ts",
      'import "../corpus/public"; import "../training/public";',
    ],
    ["src/server/corpus/public.ts", "export {};"],
    ["src/server/training/public.ts", 'import "../corpus/public";'],
  ]);
  expect(checkArchitecture(sources)).toEqual([]);
  sources.set("src/server/corpus/public.ts", 'import "../training/public";');
  const errors = checkArchitecture(sources).join("\n");
  expect(errors).toContain("dependency direction is not allowed");
  expect(errors).toContain("Dependency cycle:");
});

test("shared browser contracts cannot reference the server, even through a type-only import", () => {
  expect(
    checkArchitecture(
      new Map([
        [
          "src/domain/images/schema.ts",
          'import type { Image } from "../../server/images/public";',
        ],
        ["src/server/images/public.ts", "export interface Image {}"],
      ]),
    ).join("\n"),
  ).toContain("shared/browser code must not import server code");
});

test("application initialization belongs to the server entry, not request authentication or browser code", () => {
  const sources = new Map([
    [
      "src/server.ts",
      'import { bootstrap } from "./server/bootstrap"; bootstrap();',
    ],
    ["src/server/bootstrap.ts", "export function bootstrap() {}"],
  ]);
  expect(checkArchitecture(sources)).toEqual([]);
  sources.set("src/start.ts", 'import "./server/bootstrap";');
  expect(checkArchitecture(sources).join("\n")).toContain(
    "public.ts instead of its internals",
  );
  sources.delete("src/start.ts");
  sources.set("src/ui/Image.tsx", 'import "../server";');
  expect(checkArchitecture(sources).join("\n")).toContain(
    "shared/browser code must not import server code",
  );
});

test("bootstrap may install builtins but database infrastructure cannot import model services", () => {
  const sources = new Map([
    ["src/server/bootstrap.ts", 'import "./models/public";'],
    ["src/server/models/public.ts", "export {};"],
  ]);
  expect(checkArchitecture(sources)).toEqual([]);
  sources.set("src/server/infra/db/client.ts", 'import "../../models/public";');
  expect(checkArchitecture(sources).join("\n")).toContain(
    "dependency direction is not allowed",
  );
});

test("production cannot import fixtures, and module internals cannot import their own public entry", () => {
  const sources = new Map([
    [
      "src/server/images/store.ts",
      'import "./public"; import "../testing/fixtures";',
    ],
    ["src/server/images/public.ts", 'export * from "./store";'],
    ["src/server/testing/fixtures.ts", "export {};"],
  ]);
  const errors = checkArchitecture(sources).join("\n");
  expect(errors).toContain("production must not import test code");
  expect(errors).toContain("not their own public entry");
  expect(errors).toContain("Dependency cycle:");
});

test("dynamic imports cannot hide dependencies and new flat server files require classification", () => {
  expect(
    checkArchitecture(
      new Map([
        ["src/server/misc.ts", "const load = (name: string) => import(name);"],
      ]),
    ).join("\n"),
  ).toContain("unclassified server module");
  expect(
    checkArchitecture(
      new Map([
        [
          "src/server/agent/check.ts",
          "const load = (name: string) => import(name);",
        ],
      ]),
    ).join("\n"),
  ).toContain("literal module specifier");
});

test("pure layers reject UI imports, browser globals and nonliteral dynamic imports", () => {
  const sources = new Map([
    [
      "src/domain/images/rules.ts",
      'import { label } from "../../ui/label"; export const value = window.location.href;',
    ],
    ["src/ui/label.ts", 'export const label = "image";'],
  ]);
  expect(checkArchitecture(sources).join("\n")).toContain("layer dependency");
  expect(checkArchitecture(sources).join("\n")).toContain(
    "must not use window",
  );
  expect(
    checkArchitecture(
      new Map([
        [
          "src/lib/load.ts",
          'const name = "x"; export const load = () => import(name);',
        ],
      ]),
    ).join("\n"),
  ).toContain("literal");
});

test("shared cycles and UI-to-feature dependencies are rejected", () => {
  const sources = new Map([
    ["src/domain/a.ts", 'import { b } from "./b"; export const a = () => b;'],
    ["src/domain/b.ts", 'import { a } from "./a"; export const b = () => a;'],
    ["src/ui/panel.ts", 'import { flow } from "../features/flow";'],
    ["src/features/flow.ts", "export const flow = 1;"],
  ]);
  const errors = checkArchitecture(sources).join("\n");
  expect(errors).toContain("Dependency cycle");
  expect(errors).toContain("layer dependency");
});

test("pure rules may name a local document but cannot access the browser document", () => {
  expect(
    checkArchitecture(
      new Map([
        [
          "src/domain/parse.ts",
          "export function parse(document: { name: string }) { return document.name; }",
        ],
      ]),
    ),
  ).toEqual([]);
  expect(
    checkArchitecture(
      new Map([
        [
          "src/domain/parse.ts",
          'export const title = globalThis["document"].title;',
        ],
      ]),
    ).join("\n"),
  ).toContain("must not use document");
});

const schemaFiles = [
  "src/server/infra/db/schema.ts",
  "src/server/infra/db/auth-schema.ts",
  "src/server/infra/db/columns.ts",
];
const realSchema = await Promise.all(
  schemaFiles.map(
    async (file) =>
      [
        file,
        await Bun.file(new URL(`../${file}`, import.meta.url)).text(),
      ] as const,
  ),
);
/** Table ownership errors for one module file beside the real schema. */
function writes(file: string, source: string): string[] {
  return checkArchitecture(new Map([...realSchema, [file, source]])).filter(
    (error) => error.startsWith(`${file}:`),
  );
}

test("a module writes its own tables, reads any, and calls a write by any name", () => {
  expect(
    writes(
      "src/server/corpus/samples.ts",
      `import { modelSamples, modelSampleTags as tags, images } from "../infra/db/schema";
       import * as schema from "../infra/db/schema";
       export async function run(db, seen, hash) {
         await db.insert(modelSamples).values({});
         await db.update(tags).set({});
         await db.delete(schema.modelSampleTagItems).where();
         await db.select().from(images).for("update");
         await db.execute(sql\`select 1 from \${images} for update skip locked\`);
         await db.execute(sql\`insert into model_samples (a) values (1) on conflict (a) do update set a = 1\`);
         await db.execute(sql\`update \${modelSamples} set a = 1\`);
         await db.execute("select 1 /* delete from workers */");
         await db.execute(\`select 1 -- delete from workers\`);
         seen.delete(run); hash.update(run).digest("hex"); new Map().delete(run);
       }`,
    ),
  ).toEqual([]);
});

test("a write to another module's table is refused however the table is spelled", () => {
  const from = 'from "../infra/db/schema";';
  for (const [source, table, owner] of [
    [
      `import { modelVersions } ${from} db.update(modelVersions).set({});`,
      "modelVersions",
      "models",
    ],
    [
      `import { trainingRecords as records } ${from} db.insert(records).values({});`,
      "trainingRecords",
      "training",
    ],
    [
      `import * as schema ${from} db.delete(schema.annotationRuns).where();`,
      "annotationRuns",
      "annotation-runs",
    ],
    [
      `import { photoInbox } ${from} const inbox = photoInbox; db.delete(inbox);`,
      "photoInbox",
      "photos",
    ],
    [
      `import { users } from "../infra/db/auth-schema"; db.update(users).set({});`,
      "users",
      "auth",
    ],
    [
      "db.execute(sql`insert into inference_tasks (image_id) values (1)`);",
      "inferenceTasks",
      "inference",
    ],
    [
      'import { sql as query } from "drizzle-orm"; db.execute(query`delete from inference_tasks`);',
      "inferenceTasks",
      "inference",
    ],
    [
      `import { workers } ${from} db.execute(sql\`with gone as (delete from \${workers} returning id) select 1\`);`,
      "workers",
      "workers",
    ],
    [
      'db.execute("update/* target */workers set id = 1");',
      "workers",
      "workers",
    ],
    ['db.execute("truncate table experiments");', "experiments", "experiments"],
  ] as const)
    expect(writes("src/server/corpus/other.ts", source)).toEqual([
      `src/server/corpus/other.ts:1: only server/${owner} may write ${table}; call its public.ts instead`,
    ]);
  expect(
    writes(
      "src/functions/images.ts",
      'import { images } from "../server/infra/db/schema"; db.delete(images).where();',
    ).join("\n"),
  ).toContain("only server/images may write images");
});

test("a write whose table cannot be read off the source is refused, and so is a table without an owner", () => {
  expect(
    writes(
      "src/server/corpus/clear.ts",
      "export const clear = (db, table) => db.delete(table).where();",
    ).join("\n"),
  ).toContain("name the written table directly");
  for (const source of [
    "export const clear = (db, table) => db.delete(table);",
    "export const clear = async (tx, table) => { await tx.delete(table); };",
    "export function clear(client: Executor, table) { return client.delete(table); }",
    "export function clear(client: Executor | undefined, table) { return client!.delete(table); }",
    "export const clear = async (table) => { const client = await database(); await client.delete(table); };",
    "export const clear = async (table) => (await database()).delete(table);",
    "export const clear = (table) => transaction((work) => work.delete(table));",
    "export const clear = (client: Executor, table) => client.transaction(async (nested) => { await nested.delete(table); });",
    "export const clear = (context, table) => context.db.delete(table);",
    "export const clear = (db, table) => db.delete(table).catch(ignore);",
    "export const clear = (db, tables) => tables.map((table) => db.delete(table));",
  ])
    expect(writes("src/server/corpus/clear.ts", source), source).toEqual([
      expect.stringContaining("name the written table directly"),
    ]);
  for (const source of [
    "export const drop = (map: Map<string, string>, key) => map.delete(key);",
    "const seen = new Set(); export const drop = (key) => seen.delete(key);",
    "export const drop = (headers: Headers, key) => headers.delete(key);",
    "export const drop = (url: URL, key) => url.searchParams.delete(key);",
    "export const drop = (formData, key) => formData.delete(key);",
    "export const drop = (hash, bytes) => hash.update(bytes);",
    "class Cache { entries = new Map(); drop(key) { this.entries.delete(key); } }",
    "export const drop = (key) => { const db = new Map(); db.delete(key); };",
    "export const drop = (db: Map<string, string>, key) => db.delete(key);",
    "export const drop = (keys, seen) => transaction(async (db) => { for (const key of keys) seen.delete(key); });",
  ])
    expect(writes("src/server/corpus/clear.ts", source), source).toEqual([]);
  expect(
    writes(
      "src/server/corpus/clear.ts",
      "db.execute(sql`delete from mystery`);",
    ).join("\n"),
  ).toContain("cannot tell which table this SQL writes (mystery)");
  const [schema, ...rest] = realSchema;
  expect(
    checkArchitecture(
      new Map([
        [
          schema![0],
          `${schema![1]}\nexport const extra = pgTable("extra", {});`,
        ],
        ...rest,
      ]),
    ).join("\n"),
  ).toContain("extra has no owning module");
});

test("tests may write any table to build their fixtures", () => {
  expect(
    writes(
      "src/server/corpus/samples.test.ts",
      'import { workers } from "../infra/db/schema"; db.delete(workers).where();',
    ),
  ).toEqual([]);
});
