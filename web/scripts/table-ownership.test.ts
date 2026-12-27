import { expect, test } from "bun:test";

import { checkArchitecture } from "./architecture";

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

function writes(file: string, source: string): string[] {
  return checkArchitecture(new Map([...realSchema, [file, source]])).filter(
    (error) => error.startsWith(`${file}:`),
  );
}

test("experimentManualReadings is app-read-only even from server/experiments", () => {
  const from = 'from "../infra/db/schema";';
  expect(
    writes(
      "src/server/experiments/read.ts",
      `import { experimentManualReadings } ${from}
       export const list = (db) => db.select().from(experimentManualReadings);`,
    ),
  ).toEqual([]);
  for (const source of [
    `import { experimentManualReadings } ${from} db.insert(experimentManualReadings).values({});`,
    `import { experimentManualReadings } ${from} db.delete(experimentManualReadings).where();`,
    `db.execute(sql\`delete from experiment_manual_readings\`);`,
  ]) {
    expect(writes("src/server/experiments/write.ts", source), source).toEqual([
      expect.stringContaining(
        "experimentManualReadings is maintained by database triggers",
      ),
    ]);
  }
});

test("multi-table TRUNCATE checks every listed table", () => {
  expect(
    writes(
      "src/server/corpus/clear.ts",
      `db.execute("truncate table experiments, workers restart identity cascade");`,
    ),
  ).toEqual([
    "src/server/corpus/clear.ts:1: only server/experiments may write experiments; call its public.ts instead",
    "src/server/corpus/clear.ts:1: only server/workers may write workers; call its public.ts instead",
  ]);
  expect(
    writes(
      "src/server/corpus/clear.ts",
      `import { modelSamples, workers } from "../infra/db/schema";
       db.execute(sql\`truncate only \${modelSamples}, \${workers}\`);`,
    ),
  ).toEqual([
    "src/server/corpus/clear.ts:2: only server/workers may write workers; call its public.ts instead",
  ]);
});

test("non-static sql.raw and dynamic execute arguments are rejected", () => {
  for (const source of [
    `export const run = (db, stmt: string) => db.execute(sql.raw(stmt));`,
    `export const run = (db, tbl: string) => db.execute(sql.raw(\`delete from \${tbl}\`));`,
    `export const run = (db, stmt: string) => db.execute(sql\`\${sql.raw(stmt)}\`);`,
    `export const run = (db, stmt: string) => { const q = sql.raw(stmt); return db.execute(q); };`,
    `export const run = (db, stmt: string) => db.execute(stmt);`,
    `export const run = (db, tbl: string) => db.execute("delete from " + tbl);`,
    `export const run = (db, tbl: string) => db.execute(\`delete from \${tbl}\`);`,
  ]) {
    expect(writes("src/server/corpus/raw.ts", source), source).toEqual([
      expect.stringContaining("table ownership can be checked"),
    ]);
  }
  expect(
    writes(
      "src/server/corpus/raw.ts",
      `export const run = (db) => db.execute(sql.raw("delete from workers"));`,
    ),
  ).toEqual([
    "src/server/corpus/raw.ts:1: only server/workers may write workers; call its public.ts instead",
  ]);
  expect(
    writes(
      "src/server/corpus/raw.ts",
      `export const run = (db) => db.execute(sql\`\${sql.raw("delete from workers")}\`);`,
    ),
  ).toEqual([
    "src/server/corpus/raw.ts:1: only server/workers may write workers; call its public.ts instead",
  ]);
});

test("computed and destructured Drizzle write methods are checked without false positives", () => {
  const from = 'from "../infra/db/schema";';
  for (const source of [
    `import { workers } ${from} export const f = (db) => db["delete"](workers);`,
    `import { workers } ${from} export const f = (db) => { const op = "update"; return db[op](workers).set({}); };`,
    `import { workers } ${from} export const f = (db) => { const { delete: del } = db; return del(workers); };`,
    `import { workers } ${from} export const f = (db) => { const { insert } = db; return insert(workers).values({}); };`,
    `import { workers } ${from} export const f = (db) => { const del = db.delete; return del(workers); };`,
    `import { workers } ${from} export const f = (db) => { const del = db.delete.bind(db); return del(workers); };`,
    `import { workers } ${from} export const f = ({ delete: del }: Executor) => del(workers);`,
  ]) {
    expect(writes("src/server/corpus/indirect.ts", source), source).toEqual([
      "src/server/corpus/indirect.ts:1: only server/workers may write workers; call its public.ts instead",
    ]);
  }
  expect(
    writes(
      "src/server/corpus/indirect.ts",
      `import { workers } ${from} export const f = (db, op: string) => db[op](workers);`,
    ),
  ).toEqual([expect.stringContaining("name the database method directly")]);
  expect(
    writes(
      "src/server/corpus/indirect.ts",
      `export const f = (map: Map<string, string>, key: string) => { const { delete: del } = map; return del(key); };`,
    ),
  ).toEqual([]);
});
