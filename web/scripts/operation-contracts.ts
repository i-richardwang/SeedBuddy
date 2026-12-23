import { parse } from "@babel/parser";
import traverse, { type NodePath } from "@babel/traverse";
import type { CallExpression, Node } from "@babel/types";

type Call = NodePath<CallExpression>;

const CONTRACT_FIELDS = new Set([
  "name",
  "scopes",
  "destructive",
  "idempotent",
  "input",
  "output",
]);

function importedFrom(ref: NodePath, name: string): string | null {
  const parent = ref.scope.getBinding(name)?.path.parent;
  return parent?.type === "ImportDeclaration" ? parent.source.value : null;
}

/** An agent command takes its contract whole from the domain, so no surface restates or bends it. */
function checkCommandContract(ref: Call): string | null {
  const [config] = ref.get("arguments");
  if (!config?.isObjectExpression())
    return "a command must be defined by an object literal";
  const properties = config.node.properties;
  const spreads = properties.filter(
    (property) => property.type === "SpreadElement",
  );
  const contract = spreads[0]?.argument;
  if (
    spreads.length !== 1 ||
    contract?.type !== "MemberExpression" ||
    contract.object.type !== "Identifier" ||
    !/\/domain\/(?:[\w-]+\/)+commands$/.test(
      importedFrom(ref, contract.object.name) ?? "",
    )
  )
    return "a command must spread one contract imported from domain/*/commands";
  const restated: string[] = [];
  for (const property of properties) {
    if (property.type === "SpreadElement") continue;
    const { key } = property;
    if (property.computed && key.type !== "StringLiteral")
      return "a command must name its fields statically";
    const name =
      key.type === "Identifier"
        ? key.name
        : key.type === "StringLiteral"
          ? key.value
          : null;
    if (name && CONTRACT_FIELDS.has(name)) restated.push(name);
  }
  return restated.length
    ? `a command takes ${restated.join(", ")} from its domain contract`
    : null;
}

/**
 * The bundler extracts a handler only from a static top-level chain; built any other way, server
 * code would reach the browser. The chain also states who may call and what a write accepts.
 */
function checkServerFunction(ref: Call): string[] {
  const links = new Map<string, Call>();
  let chain: NodePath = ref;
  while (
    chain.parentPath?.isMemberExpression() &&
    chain.parentPath.node.object === chain.node &&
    chain.parentPath.node.property.type === "Identifier" &&
    chain.parentPath.parentPath?.isCallExpression() &&
    chain.parentPath.parentPath.node.callee === chain.parentPath.node
  ) {
    const call: Call = chain.parentPath.parentPath;
    links.set(chain.parentPath.node.property.name, call);
    chain = call;
  }
  const errors: string[] = [];
  if (
    links.get("handler") !== chain ||
    !chain.parentPath?.isVariableDeclarator() ||
    !chain.parentPath.parentPath?.parentPath?.isExportNamedDeclaration()
  )
    errors.push(
      "a Server Function must be one exported top-level createServerFn chain ending in its handler",
    );
  const guards = links.get("middleware")?.node.arguments[0];
  if (
    guards?.type !== "ArrayExpression" ||
    !guards.elements.some(
      (guard) =>
        guard?.type === "Identifier" &&
        importedFrom(ref, guard.name) === "./access",
    )
  )
    errors.push("a Server Function must declare who may call it with ./access");
  const options = ref.node.arguments[0];
  const reads =
    options?.type === "ObjectExpression" &&
    options.properties.some(
      (property) =>
        property.type === "ObjectProperty" &&
        property.key.type === "Identifier" &&
        property.key.name === "method" &&
        property.value.type === "StringLiteral" &&
        property.value.value === "GET",
    );
  const validator = links.get("validator")?.node.arguments[0];
  const handler = links.get("handler")?.get("arguments")[0];
  if (!reads && !validator && handler && mayReadInput(handler))
    errors.push(
      "a write without a validator must have an inline handler that takes no data",
    );
  if (!reads && validator) {
    let schema: Node = validator;
    while (schema.type === "MemberExpression") schema = schema.object;
    if (
      schema.type !== "Identifier" ||
      !importedFrom(ref, schema.name)?.startsWith("../domain/")
    )
      errors.push(
        "a write must validate with a schema imported from the domain",
      );
  }
  return errors;
}

/** Whether a handler may look at `data`: anything but an inline function that visibly does not. */
function mayReadInput(handler: NodePath): boolean {
  if (!handler.isFunction()) return true;
  const [context] = handler.node.params;
  if (!context) return false;
  if (context.type === "ObjectPattern")
    return context.properties.some(
      (property) =>
        property.type === "RestElement" ||
        property.computed ||
        property.key.type !== "Identifier" ||
        property.key.name === "data",
    );
  if (context.type !== "Identifier") return true;
  const uses = handler.scope.getBinding(context.name)?.referencePaths ?? [];
  return uses.some(({ node, parent }) => {
    const named =
      parent?.type === "MemberExpression" &&
      parent.object === node &&
      !parent.computed &&
      parent.property.type === "Identifier"
        ? parent.property.name
        : "data";
    return named === "data";
  });
}

export function checkOperationContracts(
  sources: ReadonlyMap<string, string>,
): string[] {
  const errors: string[] = [];
  for (const [file, source] of sources) {
    const agent = file.startsWith("src/server/agent/");
    if (
      !(agent || file.startsWith("src/functions/")) ||
      file.endsWith(".test.ts")
    )
      continue;
    const tree = parse(source, {
      sourceType: "module",
      plugins: ["typescript"],
    });
    traverse(tree, {
      CallExpression(ref) {
        if (ref.node.callee.type !== "Identifier") return;
        const refuse = (reason: string) =>
          errors.push(`${file}:${ref.node.loc?.start.line}: ${reason}`);
        if (!agent) {
          if (ref.node.callee.name === "createServerFn")
            checkServerFunction(ref).forEach(refuse);
          return;
        }
        if (ref.node.callee.name !== "command") return;
        const drift = checkCommandContract(ref);
        if (drift) refuse(drift);
        const [config] = ref.get("arguments");
        if (!config?.isObjectExpression()) return;
        const properties = config.get("properties");
        const ownership = properties.find(
          (p) =>
            p.isObjectProperty() &&
            p.node.key.type === "Identifier" &&
            p.node.key.name === "transaction",
        );
        if (!ownership?.isObjectProperty()) return; // TypeScript requires explicit ownership.
        const value = ownership.node.value;
        if (value.type !== "StringLiteral" || value.value !== "operation")
          return;
        const handler = properties.find(
          (p) =>
            p.isObjectProperty() &&
            p.node.key.type === "Identifier" &&
            p.node.key.name === "handler",
        );
        const fn = handler?.isObjectProperty()
          ? handler.get("value")
          : undefined;
        const executor = fn?.isFunction() ? fn.node.params[1] : undefined;
        if (
          !fn?.isFunction() ||
          executor?.type !== "Identifier" ||
          !fn.scope.getBinding(executor.name)?.referenced
        ) {
          refuse("an operation-owned command must use its executor parameter");
        }
      },
    });
  }
  return errors;
}
