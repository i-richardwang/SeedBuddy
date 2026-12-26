import { posix as path } from "node:path";

import { type ParseResult, parse } from "@babel/parser";
import traverse, { type NodePath } from "@babel/traverse";
import type {
  CallExpression,
  File,
  Identifier,
  MemberExpression,
  Node,
  ObjectPattern,
  ObjectProperty,
  TemplateLiteral,
  TSTypeAnnotation,
} from "@babel/types";

const SCHEMA = "src/server/infra/db/schema.ts";
/** Better Auth and OAuth tables live in their own file, and `auth` writes all of them. */
const AUTH_SCHEMA = "src/server/infra/db/auth-schema.ts";

/** Tables maintained solely by database triggers; application code may only read them. */
const READ_ONLY_TABLES = new Set(["experimentManualReadings"]);

const TRIGGER_ONLY = Symbol("trigger-only");
type TableOwner = string | typeof TRIGGER_ONLY | null;

/** The one server module that may insert into, update or delete from each table. Any module may read. */
const TABLE_OWNERS: Readonly<Record<string, readonly string[]>> = {
  models: ["models", "modelVersions", "modelUploads"],
  corpus: [
    "modelSamples",
    "modelSampleSources",
    "modelSampleRemovals",
    "modelSampleTags",
    "modelSampleTagItems",
  ],
  images: ["images", "imageDishes"],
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
    "legacyArchivedImagePins",
    "experimentManualReadingRevisions",
    "experimentResultReleases",
    "experimentResultReleaseImages",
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
const DB_METHODS = new Set([...WRITES, "execute"]);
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
  /(?<!\b(?:for|on|do|key)\s+)\b(?:insert\s+into|update|delete\s+from|merge\s+into)\s+(?:only\s+)?(?:(?:"?\w+"?\.)?"?(\w+)"?|«(\d+)»)/gi;
const TRUNCATE_IN_SQL =
  /\btruncate(?:\s+table)?\s+([\s\S]*?)(?=\b(?:restart|continue)\s+identity\b|\b(?:cascade|restrict)\b|;|$)/gi;
const TRUNCATE_TARGET =
  /^\s*(?:only\s+)?(?:(?:"?\w+"?\.)?"?(\w+)"?|«(\d+)»)\s*\*?\s*$/i;

interface Tables {
  /** Exported name to owner; TRIGGER_ONLY for trigger-maintained tables, null when undeclared. */
  owners: Map<string, TableOwner>;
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
  const declared = new Map<string, TableOwner>(
    Object.entries(TABLE_OWNERS).flatMap(([owner, tables]) =>
      tables.map((table) => [table, owner] as const),
    ),
  );
  for (const table of READ_ONLY_TABLES) declared.set(table, TRIGGER_ONLY);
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
    ref.node.callee.name === "alias" &&
    ref.node.arguments.length > 0
  )
    return tableNamed(file, ref.get("arguments")[0]!);
  return null;
}

function calledName({ callee }: CallExpression): string | null {
  if (callee.type === "Identifier") return callee.name;
  return callee.type === "MemberExpression" &&
    callee.property.type === "Identifier"
    ? callee.property.name
    : null;
}

function isExecutorTypeAnnotation(
  annotation: TSTypeAnnotation | Node | null | undefined,
): boolean {
  if (annotation?.type !== "TSTypeAnnotation") return false;
  const type = annotation.typeAnnotation;
  const members = type.type === "TSUnionType" ? type.types : [type];
  return members.some(
    (member) =>
      member.type === "TSTypeReference" &&
      member.typeName.type === "Identifier" &&
      EXECUTOR_TYPES.has(member.typeName.name),
  );
}

/**
 * Whether an expression is a database client or transaction rather than a Map, Set, Headers or
 * hash, whose `delete` and `update` look alike. What the binding is declared as decides first;
 * only an undeclared parameter falls back to its name.
 */
function isExecutor(ref: NodePath<Node | null | undefined>): boolean {
  const { node } = ref;
  if (ref.isAwaitExpression()) return isExecutor(ref.get("argument"));
  if (ref.isTSNonNullExpression()) return isExecutor(ref.get("expression"));
  if (ref.isTSAsExpression()) return isExecutor(ref.get("expression"));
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
    return isExecutorTypeAnnotation(annotation);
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

/** Resolves a compile-time constant string literal or static template literal. */
function staticString(
  ref: NodePath<Node | null | undefined>,
  seen = new Set<Node>(),
): string | null {
  const { node } = ref;
  if (!node || seen.has(node)) return null;
  seen.add(node);
  if (node.type === "StringLiteral") return node.value;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0)
    return node.quasis[0]?.value.cooked ?? node.quasis[0]?.value.raw ?? "";
  if (node.type === "Identifier") {
    const binding = ref.scope.getBinding(node.name);
    if (
      binding?.constant &&
      binding.path.isVariableDeclarator() &&
      binding.path.node.init
    )
      return staticString(binding.path.get("init"), seen);
  }
  return null;
}

function memberMethodName(ref: NodePath<MemberExpression>): {
  name: string | null;
  dynamic: boolean;
} {
  const { computed, property } = ref.node;
  if (!computed && property.type === "Identifier")
    return { name: property.name, dynamic: false };
  if (computed) {
    const name = staticString(ref.get("property"));
    return { name, dynamic: name === null };
  }
  return { name: null, dynamic: false };
}

function objectPropertyKeyName(ref: NodePath<ObjectProperty>): string | null {
  const { computed, key } = ref.node;
  if (!computed && key.type === "Identifier") return key.name;
  if (!computed && key.type === "StringLiteral") return key.value;
  if (computed) return staticString(ref.get("key"));
  return null;
}

/** Detects a Drizzle write/execute method bound from an executor via destructuring or assignment. */
function executorMethodAlias(ref: NodePath<Identifier>): string | null {
  const binding = ref.scope.getBinding(ref.node.name);
  if (!binding) return null;
  const { path: declaration, identifier } = binding;
  if (declaration.isVariableDeclarator() && declaration.node.init) {
    const init = declaration.get("init");
    if (declaration.node.id.type === "Identifier" && binding.constant) {
      let target: NodePath<Node | null | undefined> = init;
      if (
        target.isCallExpression() &&
        target.get("callee").isMemberExpression() &&
        memberMethodName(target.get("callee") as NodePath<MemberExpression>)
          .name === "bind"
      ) {
        target = (target.get("callee") as NodePath<MemberExpression>).get(
          "object",
        );
      }
      if (target.isMemberExpression() && isExecutor(target.get("object"))) {
        const { name } = memberMethodName(target);
        return name && DB_METHODS.has(name) ? name : null;
      }
    }
    if (declaration.node.id.type === "ObjectPattern" && isExecutor(init)) {
      const pattern = declaration.get("id") as NodePath<ObjectPattern>;
      for (const prop of pattern.get("properties")) {
        if (prop.isObjectProperty() && prop.node.value === identifier) {
          const name = objectPropertyKeyName(prop);
          return name && DB_METHODS.has(name) ? name : null;
        }
      }
    }
  }
  if (binding.kind === "param" && declaration.isObjectPattern()) {
    if (!isExecutorTypeAnnotation(declaration.node.typeAnnotation)) return null;
    for (const prop of declaration.get("properties")) {
      if (prop.isObjectProperty() && prop.node.value === identifier) {
        const name = objectPropertyKeyName(prop);
        return name && DB_METHODS.has(name) ? name : null;
      }
    }
  }
  return null;
}

/** Template text with each interpolation replaced by its position. */
function sqlText({ quasis }: TemplateLiteral): string {
  return quasis
    .map(({ value }, at) =>
      at === quasis.length - 1 ? value.raw : `${value.raw}«${at}»`,
    )
    .join("");
}

function takesSql(node: Node) {
  return (
    node.type === "CallExpression" &&
    node.callee.type === "MemberExpression" &&
    node.callee.property.type === "Identifier" &&
    ["raw", "execute"].includes(node.callee.property.name)
  );
}

function isSqlIdentifier(
  ref: NodePath<Node>,
  identifier: Node | null | undefined,
): boolean {
  if (identifier?.type !== "Identifier") return false;
  if (identifier.name === "sql") return true;
  const declaration = ref.scope.getBinding(identifier.name)?.path;
  if (!declaration?.isImportSpecifier()) return false;
  const parent = declaration.parentPath;
  const imported = declaration.node.imported;
  return (
    parent?.isImportDeclaration() &&
    parent.node.source.value === "drizzle-orm" &&
    (imported.type === "Identifier" ? imported.name : imported.value) === "sql"
  );
}

function isSqlRawCall(
  ref: NodePath<Node | null | undefined>,
): ref is NodePath<CallExpression> {
  if (!ref.isCallExpression()) return false;
  const callee = ref.get("callee");
  if (!callee.isMemberExpression()) return false;
  return (
    memberMethodName(callee).name === "raw" &&
    isSqlIdentifier(ref, callee.node.object)
  );
}

function followConstant(
  ref: NodePath<Node | null | undefined>,
  seen = new Set<Node>(),
): NodePath<Node | null | undefined> {
  const { node } = ref;
  if (!node || seen.has(node)) return ref;
  seen.add(node);
  if (node.type === "Identifier") {
    const binding = ref.scope.getBinding(node.name);
    if (
      binding?.constant &&
      binding.path.isVariableDeclarator() &&
      binding.path.node.init
    )
      return followConstant(binding.path.get("init"), seen);
  }
  return ref;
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
    for (const table of [
      ...Object.values(TABLE_OWNERS).flat(),
      ...READ_ONLY_TABLES,
    ])
      if (!owners.has(table))
        errors.push(`TABLE_OWNERS names ${table}, which ${SCHEMA} does not`);
  }
  for (const [file, source] of sources) {
    const writer = moduleOf(file);
    const checkedSqlNodes = new Set<Node>();
    const report = (node: Node, reason: string) =>
      errors.push(`${file}:${node.loc?.start.line}: ${reason}`);
    const check = (node: Node, table: string) => {
      const owner = owners.get(table);
      if (owner === undefined)
        report(node, `writes ${table}, which is not a table of the schema`);
      else if (owner === TRIGGER_ONLY)
        report(
          node,
          `${table} is maintained by database triggers and cannot be written by application code`,
        );
      else if (owner !== null && owner !== writer)
        report(
          node,
          `only server/${owner} may write ${table}; call its public.ts instead`,
        );
    };
    const checkSqlTarget = (
      node: Node,
      literal: string | undefined,
      position: string | undefined,
      expressions: NodePath[],
    ) => {
      const expression =
        position !== undefined ? expressions[Number(position)] : undefined;
      const table = literal
        ? exportedAs.get(literal.toLowerCase())
        : expression && tableNamed(file, expression);
      if (table) check(node, table);
      else
        report(
          node,
          `cannot tell which table this SQL writes${literal ? ` (${literal})` : ""}`,
        );
    };
    const checkSql = (
      node: Node,
      text: string,
      expressions: NodePath[] = [],
    ) => {
      if (checkedSqlNodes.has(node)) return;
      checkedSqlNodes.add(node);
      const statements = text.replace(/--.*$|\/\*[\s\S]*?\*\//gm, " ");
      for (const [, literal, position] of statements.matchAll(WRITTEN_IN_SQL)) {
        checkSqlTarget(node, literal, position, expressions);
      }
      for (const [, targets] of statements.matchAll(TRUNCATE_IN_SQL)) {
        for (const target of targets!.split(",")) {
          const match = TRUNCATE_TARGET.exec(target);
          if (match) checkSqlTarget(node, match[1], match[2], expressions);
          else report(node, "cannot tell which table this SQL writes");
        }
      }
    };
    const checkRawCall = (call: NodePath<CallExpression>) => {
      const rawArg =
        call.node.arguments.length === 1 ? call.get("arguments")[0]! : null;
      const text = rawArg ? staticString(rawArg) : null;
      if (text !== null) checkSql(rawArg!.node, text);
      else
        report(
          call.node,
          "sql.raw() passed to execute() must use a static string literal so table ownership can be checked",
        );
    };
    const checkExecutedArg = (arg: NodePath<Node | null | undefined>) => {
      const resolved = followConstant(arg);
      const { node } = resolved;
      if (!node) return;
      if (node.type === "StringLiteral") {
        checkSql(node, node.value);
        return;
      }
      if (node.type === "TemplateLiteral") {
        if (node.expressions.length === 0) checkSql(node, sqlText(node));
        else
          report(
            node,
            "execute() requires a static SQL literal or sql`...` template so table ownership can be checked",
          );
        return;
      }
      if (
        resolved.isTaggedTemplateExpression() &&
        isSqlIdentifier(resolved, resolved.node.tag)
      ) {
        const quasi = resolved.get("quasi");
        checkSql(quasi.node, sqlText(quasi.node), quasi.get("expressions"));
        for (const expr of quasi.get("expressions")) {
          const inner = followConstant(expr);
          if (isSqlRawCall(inner)) checkRawCall(inner);
        }
        return;
      }
      if (isSqlRawCall(resolved)) {
        checkRawCall(resolved);
        return;
      }
      report(
        arg.node ?? node,
        "execute() requires a static SQL literal or sql`...` template so table ownership can be checked",
      );
    };
    const checkWriteCall = (
      ref: NodePath<CallExpression>,
      knownExecutor: boolean,
    ) => {
      if (ref.node.arguments.length !== 1) return;
      const table = tableNamed(file, ref.get("arguments")[0]!);
      if (table !== null) return check(ref.node, table);
      const clause = ref.parentPath;
      const followed =
        clause.isMemberExpression() &&
        clause.node.object === ref.node &&
        clause.node.property.type === "Identifier" &&
        WRITE_CLAUSES.has(clause.node.property.name);
      // A bare `db.delete(table)` has no clause and clears the whole table.
      if (followed || knownExecutor)
        report(
          ref.node,
          "name the written table directly from the schema so its owner can be checked",
        );
    };
    traverse(ast(source), {
      CallExpression(ref) {
        const callee = ref.get("callee");
        if (callee.isMemberExpression()) {
          const executor = isExecutor(callee.get("object"));
          const { name, dynamic } = memberMethodName(callee);
          if (dynamic && executor) {
            report(
              ref.node,
              "name the database method directly so table ownership can be checked",
            );
            return;
          }
          if (name === "execute" && executor && ref.node.arguments.length > 0) {
            checkExecutedArg(ref.get("arguments")[0]!);
            return;
          }
          if (name && WRITES.has(name)) checkWriteCall(ref, executor);
          return;
        }
        if (callee.isIdentifier()) {
          const method = executorMethodAlias(callee);
          if (!method) return;
          if (method === "execute" && ref.node.arguments.length > 0) {
            checkExecutedArg(ref.get("arguments")[0]!);
            return;
          }
          if (WRITES.has(method)) checkWriteCall(ref, true);
        }
      },
      TemplateLiteral(ref) {
        const { parent } = ref;
        const { tag } =
          parent.type === "TaggedTemplateExpression" ? parent : { tag: null };
        if (isSqlIdentifier(ref, tag)) {
          checkSql(ref.node, sqlText(ref.node), ref.get("expressions"));
        } else if (takesSql(parent) && ref.node.expressions.length === 0) {
          checkSql(ref.node, sqlText(ref.node));
        }
      },
      StringLiteral(ref) {
        if (takesSql(ref.parent)) checkSql(ref.node, ref.node.value);
      },
    });
  }
  return errors;
}
