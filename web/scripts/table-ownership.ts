import { posix as path } from "node:path";

import { type ParseResult, parse } from "@babel/parser";
import traverse, { type NodePath } from "@babel/traverse";
import type { CallExpression, File, Node, TemplateLiteral } from "@babel/types";

const SCHEMA = "src/server/infra/db/schema.ts";
/** Better Auth and OAuth tables live in their own file, and `auth` writes all of them. */
const AUTH_SCHEMA = "src/server/infra/db/auth-schema.ts";

/** The one server module that may insert into, update or delete from each table. Any module may read. */
export const TABLE_OWNERS: Readonly<Record<string, readonly string[]>> = {
  models: ["models", "modelVersions", "modelUploads"],
  corpus: ["modelSamples", "modelSampleTags", "modelSampleTagItems"],
  images: ["images"],
  photos: ["photoInbox"],
  annotations: [
    "annotations",
    "annotationRevisions",
    "annotationChangesets",
    "changesetImages",
    "changesetOps",
  ],
  "annotation-runs": [
    "annotationRuns",
    "annotationTasks",
    "annotationPreviews",
  ],
  experiments: [
    "experiments",
    "experimentTreatments",
    "experimentObservations",
    "experimentUnits",
    "experimentCultureEvents",
    "experimentObservationImages",
    "experimentArchivedImagePins",
    "experimentManualReadings",
  ],
  inference: ["inferenceTasks", "inferenceAttempts", "inferenceOutcomes"],
  training: [
    "trainingSnapshots",
    "trainingSnapshotImages",
    "trainingRecords",
    "trainingRecordTrainImages",
    "trainingJobs",
    "trainingAttempts",
    "trainingEpochs",
  ],
  workers: ["workers", "workerSessions"],
};

const WRITES = new Set(["insert", "update", "delete"]);
/** What only a Drizzle write is followed by, unlike `map.delete(key)` or `hash.update(bytes)`. */
const WRITE_CLAUSES = new Set([
  "values",
  "select",
  "set",
  "where",
  "returning",
]);

/** What the codebase calls a Drizzle client or transaction, as a variable or a property. */
const EXECUTOR_NAMES = new Set(["db", "tx", "trx", "executor", "database"]);
const EXECUTOR_TYPES = new Set(["Executor", "Transaction"]);
/** Functions that answer with an executor, and those that hand one to their callback. */
const EXECUTOR_SOURCES = new Set(["database"]);
const EXECUTOR_LENDERS = new Set([
  "transaction",
  "inTransaction",
  "snapshot",
  "inSnapshot",
]);

// Not `for update`, `on update` or `do update set`, which name no table of their own.
const WRITTEN_IN_SQL =
  /(?<!\b(?:for|on|do|key)\s+)\b(?:insert\s+into|update|delete\s+from|merge\s+into|truncate(?:\s+table)?)\s+(?:only\s+)?(?:(?:"?\w+"?\.)?"?(\w+)"?|«(\d+)»)/gi;

interface Tables {
  /** Exported name to owner; null when no module is declared for it. */
  owners: Map<string, string | null>;
  /** SQL name to exported name. */
  exportedAs: Map<string, string>;
}

function ast(source: string): ParseResult<File> {
  return parse(source, {
    sourceType: "module",
    plugins: ["typescript", "jsx"],
  });
}

function readTables(sources: ReadonlyMap<string, string>): Tables {
  const declared = new Map(
    Object.entries(TABLE_OWNERS).flatMap(([owner, tables]) =>
      tables.map((table) => [table, owner] as const),
    ),
  );
  const tables: Tables = { owners: new Map(), exportedAs: new Map() };
  for (const file of [SCHEMA, AUTH_SCHEMA]) {
    const source = sources.get(file);
    if (source === undefined) continue;
    traverse(ast(source), {
      VariableDeclarator({ node: { id, init } }) {
        if (
          id.type !== "Identifier" ||
          init?.type !== "CallExpression" ||
          init.callee.type !== "Identifier" ||
          init.callee.name !== "pgTable" ||
          init.arguments[0]?.type !== "StringLiteral"
        )
          return;
        tables.owners.set(
          id.name,
          file === AUTH_SCHEMA ? "auth" : (declared.get(id.name) ?? null),
        );
        tables.exportedAs.set(init.arguments[0].value, id.name);
      },
    });
  }
  return tables;
}

function schemaImport(file: string, specifier: string): boolean {
  if (!specifier.startsWith(".")) return false;
  const target = path.normalize(path.join(path.dirname(file), specifier));
  return [SCHEMA, AUTH_SCHEMA].some(
    (schema) => target === schema || `${target}.ts` === schema,
  );
}

/** The schema export an expression names, through import aliases, namespaces, `alias()` and local constants. */
function tableNamed(
  file: string,
  ref: NodePath<Node | null | undefined>,
): string | null {
  const { node } = ref;
  if (node?.type === "Identifier") {
    const binding = ref.scope.getBinding(node.name);
    if (!binding) return null;
    const { path: declaration } = binding;
    if (declaration.isImportSpecifier()) {
      const parent = declaration.parentPath;
      if (
        !parent?.isImportDeclaration() ||
        !schemaImport(file, parent.node.source.value)
      )
        return null;
      const { imported } = declaration.node;
      return imported.type === "Identifier" ? imported.name : imported.value;
    }
    if (declaration.isVariableDeclarator() && binding.constant)
      return tableNamed(file, declaration.get("init"));
    return null;
  }
  if (ref.isMemberExpression() && !ref.node.computed) {
    const { object, property } = ref.node;
    if (object.type !== "Identifier" || property.type !== "Identifier")
      return null;
    const namespace = ref.scope.getBinding(object.name)?.path;
    const parent = namespace?.parentPath;
    return namespace?.isImportNamespaceSpecifier() &&
      parent?.isImportDeclaration() &&
      schemaImport(file, parent.node.source.value)
      ? property.name
      : null;
  }
  if (
    ref.isCallExpression() &&
    ref.node.callee.type === "Identifier" &&
    ref.node.callee.name === "alias"
  )
    return tableNamed(file, ref.get("arguments.0") as NodePath);
  return null;
}

function calledName({ callee }: CallExpression): string | null {
  if (callee.type === "Identifier") return callee.name;
  return callee.type === "MemberExpression" &&
    callee.property.type === "Identifier"
    ? callee.property.name
    : null;
}

/**
 * Whether an expression is a database client or transaction rather than a Map, Set, Headers or
 * hash, whose `delete` and `update` look alike. What the binding is declared as decides first;
 * only an undeclared parameter falls back to its name.
 */
function isExecutor(ref: NodePath<Node | null | undefined>): boolean {
  const { node } = ref;
  if (
    ref.isAwaitExpression() ||
    ref.isTSNonNullExpression() ||
    ref.isTSAsExpression()
  )
    return isExecutor(
      ref.get(ref.isAwaitExpression() ? "argument" : "expression") as NodePath,
    );
  if (ref.isLogicalExpression())
    return isExecutor(ref.get("left")) || isExecutor(ref.get("right"));
  if (node?.type === "CallExpression")
    return EXECUTOR_SOURCES.has(calledName(node) ?? "");
  if (node?.type === "MemberExpression")
    return (
      !node.computed &&
      node.property.type === "Identifier" &&
      EXECUTOR_NAMES.has(node.property.name)
    );
  if (node?.type !== "Identifier") return false;
  const binding = ref.scope.getBinding(node.name);
  const { identifier, path: declaration } = binding ?? {};
  const annotation = identifier?.typeAnnotation;
  if (annotation?.type === "TSTypeAnnotation") {
    const type = annotation.typeAnnotation;
    const members = type.type === "TSUnionType" ? type.types : [type];
    return members.some(
      (member) =>
        member.type === "TSTypeReference" &&
        member.typeName.type === "Identifier" &&
        EXECUTOR_TYPES.has(member.typeName.name),
    );
  }
  if (declaration?.isVariableDeclarator() && declaration.node.init)
    return isExecutor(declaration.get("init"));
  const call = binding?.kind === "param" ? binding.scope.path.parentPath : null;
  if (
    call?.isCallExpression() &&
    EXECUTOR_LENDERS.has(calledName(call.node) ?? "")
  )
    return true;
  return EXECUTOR_NAMES.has(node.name);
}

/** Template text with each interpolation replaced by its position, and SQL comments dropped. */
function sqlText({ quasis }: TemplateLiteral): string {
  return quasis
    .map(({ value }, at) =>
      at === quasis.length - 1 ? value.raw : `${value.raw}«${at}»`,
    )
    .join("")
    .replace(/--.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");
}

function isSqlTag(ref: NodePath<TemplateLiteral>, tag: Node | null): boolean {
  if (tag?.type !== "Identifier") return false;
  if (tag.name === "sql") return true;
  const declaration = ref.scope.getBinding(tag.name)?.path;
  if (!declaration?.isImportSpecifier()) return false;
  const parent = declaration.parentPath;
  const imported = declaration.node.imported;
  return (
    parent?.isImportDeclaration() &&
    parent.node.source.value === "drizzle-orm" &&
    (imported.type === "Identifier" ? imported.name : imported.value) === "sql"
  );
}

/**
 * Each table has one owning server module. Checks Drizzle writes and the statements inside `sql`
 * templates, and refuses a write whose table cannot be read off the source.
 */
export function checkTableOwnership(
  sources: ReadonlyMap<string, string>,
  moduleOf: (file: string) => string | null,
): string[] {
  const { owners, exportedAs } = readTables(sources);
  const errors: string[] = [];
  for (const [table, owner] of owners) {
    if (owner === null)
      errors.push(`${SCHEMA}: ${table} has no owning module in TABLE_OWNERS`);
  }
  if (sources.has(SCHEMA)) {
    for (const table of Object.values(TABLE_OWNERS).flat())
      if (!owners.has(table))
        errors.push(`TABLE_OWNERS names ${table}, which ${SCHEMA} does not`);
  }
  for (const [file, source] of sources) {
    const writer = moduleOf(file);
    const report = (node: Node, reason: string) =>
      errors.push(`${file}:${node.loc?.start.line}: ${reason}`);
    const check = (node: Node, table: string) => {
      const owner = owners.get(table);
      if (owner === undefined)
        report(node, `writes ${table}, which is not a table of the schema`);
      else if (owner !== null && owner !== writer)
        report(
          node,
          `only server/${owner} may write ${table}; call its public.ts instead`,
        );
    };
    traverse(ast(source), {
      CallExpression(ref) {
        const { callee } = ref.node;
        if (
          callee.type !== "MemberExpression" ||
          callee.property.type !== "Identifier" ||
          callee.computed ||
          !WRITES.has(callee.property.name) ||
          ref.node.arguments.length !== 1
        )
          return;
        const table = tableNamed(file, ref.get("arguments.0") as NodePath);
        if (table !== null) return check(ref.node, table);
        const clause = ref.parentPath;
        const followed =
          clause.isMemberExpression() &&
          clause.node.object === ref.node &&
          clause.node.property.type === "Identifier" &&
          WRITE_CLAUSES.has(clause.node.property.name);
        // A bare `db.delete(table)` has no clause and clears the whole table.
        if (followed || isExecutor(ref.get("callee.object") as NodePath))
          report(
            ref.node,
            "name the written table directly from the schema so its owner can be checked",
          );
      },
      TemplateLiteral(ref) {
        const { parent } = ref;
        const { tag } =
          parent.type === "TaggedTemplateExpression" ? parent : { tag: null };
        // `sql.raw` and `execute` take plain strings.
        const raw =
          parent.type === "CallExpression" &&
          parent.callee.type === "MemberExpression" &&
          parent.callee.property.type === "Identifier" &&
          ["raw", "execute"].includes(parent.callee.property.name);
        if (!isSqlTag(ref, tag) && !raw) return;
        for (const [, literal, position] of sqlText(ref.node).matchAll(
          WRITTEN_IN_SQL,
        )) {
          const table =
            literal !== undefined
              ? (exportedAs.get(literal.toLowerCase()) ?? null)
              : tableNamed(
                  file,
                  ref.get(`expressions.${Number(position)}`) as NodePath,
                );
          if (table === null)
            report(
              ref.node,
              `cannot tell which table this SQL writes${literal ? ` (${literal})` : ""}`,
            );
          else check(ref.node, table);
        }
      },
      StringLiteral(ref) {
        const call = ref.parentPath;
        if (
          !call.isCallExpression() ||
          call.node.callee.type !== "MemberExpression" ||
          call.node.callee.property.type !== "Identifier" ||
          !["raw", "execute"].includes(call.node.callee.property.name)
        )
          return;
        for (const [, literal] of ref.node.value.matchAll(WRITTEN_IN_SQL)) {
          const table = exportedAs.get(literal?.toLowerCase() ?? "");
          if (table) check(ref.node, table);
          else
            report(
              ref.node,
              `cannot tell which table this SQL writes (${literal})`,
            );
        }
      },
    });
  }
  return errors;
}
