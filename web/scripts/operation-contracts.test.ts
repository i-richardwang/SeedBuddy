import { expect, test } from "bun:test";

import { checkOperationContracts } from "./operation-contracts";

const check = (handler: string, transaction = "operation") =>
  checkOperationContracts(
    new Map([
      [
        "src/server/agent/models.ts",
        `import { modelCommands } from "../../domain/models/commands";
         command({ ...modelCommands.create, transaction: "${transaction}", handler: ${handler} });`,
      ],
    ]),
  );
test("shared commands consume their executor; service commands need none", () => {
  expect(check("(input) => save(input)")).toHaveLength(1);
  expect(check("(input, tx) => save(input)")).toHaveLength(1);
  expect(check("(input, tx) => save(input, tx)")).toEqual([]);
  expect(check("(input) => save(input)", "service")).toEqual([]);
  expect(
    check(
      "(input, tx) => { const nested = (tx) => tx; return save(input, nested(null)); }",
    ),
  ).toHaveLength(1);
});

const COMMANDS =
  'import { modelCommands } from "../../domain/models/commands";\n';
const HANDLER = 'transaction: "service", handler: (input) => save(input)';
test("a command takes its whole contract from the domain", () => {
  const agent = (source: string) =>
    checkOperationContracts(new Map([["src/server/agent/models.ts", source]]));
  expect(
    agent(`${COMMANDS}command({ ...modelCommands.create, ${HANDLER} });`),
  ).toEqual([]);
  for (const source of [
    `command({ name: "create-model", scopes: [], destructive: false, input, output, ${HANDLER} });`,
    `${COMMANDS}command({ ...modelCommands.create, input: other, ${HANDLER} });`,
    `${COMMANDS}command({ ...modelCommands.create, "input": other, ${HANDLER} });`,
    `${COMMANDS}command({ ...modelCommands.create, [field]: other, ${HANDLER} });`,
    `${COMMANDS}command({ ...modelCommands.create, ...overrides, ${HANDLER} });`,
    `${COMMANDS}command({ ...modelCommands.create, ...modelCommands.delete, ${HANDLER} });`,
    `import { local } from "./local";\ncommand({ ...local.create, ${HANDLER} });`,
    `const local = {};\ncommand({ ...local.create, ${HANDLER} });`,
    `${COMMANDS}command(modelCommands.create);`,
  ])
    expect(agent(source)).toHaveLength(1);
});

test("a Server Function is a static chain that names its caller and validates writes with the domain", () => {
  const functions = (source: string) =>
    checkOperationContracts(
      new Map([
        [
          "src/functions/models.ts",
          `import { signedIn } from "./access";
           import { modelCommands } from "../domain/models/commands";
           import { modelRefSchema } from "../domain/models/schema";
           import { z } from "zod";
           ${source}`,
        ],
      ]),
    );
  const guard = ".middleware([signedIn])";
  const post = 'createServerFn({ method: "POST" })';
  const get = 'createServerFn({ method: "GET" })';
  for (const source of [
    `export const a = ${post}${guard}.validator(modelCommands.create.input).handler(run);`,
    `export const a = ${post}${guard}.validator(modelRefSchema).handler(run);`,
    `export const a = ${post}${guard}.handler(() => run());`,
    `export const a = ${post}${guard}.handler(({ context }) => run(context.user));`,
    `export const a = ${post}${guard}.handler(async (call) => run(call.context.user));`,
    `export const a = ${get}${guard}.handler(run);`,
    `export const a = ${get}${guard}.validator(modelRefSchema.extend({ tab: z.string() })).handler(run);`,
  ])
    expect(functions(source)).toEqual([]);
  for (const source of [
    `export const a = ${post}.validator(modelRefSchema).handler(run);`,
    `const open = {};\nexport const a = ${get}.middleware([open]).handler(run);`,
    `export const a = ${post}${guard}.validator(z.strictObject({})).handler(run);`,
    `export const a = ${post}${guard}.validator(modelRefSchema.extend({})).handler(run);`,
    `const schema = z.null();\nexport const a = ${post}${guard}.validator(schema).handler(run);`,
    `export const a = createServerFn()${guard}.validator(z.null()).handler(run);`,
    `export const a = ${post}${guard}.handler(({ data }) => run(data));`,
    `export const a = ${post}${guard}.handler(({ data: input, context }) => run(input, context));`,
    `export const a = ${post}${guard}.handler(({ context, ...rest }) => run(rest, context));`,
    `export const a = ${post}${guard}.handler((call) => run(call.data));`,
    `export const a = ${post}${guard}.handler((call) => run(call["data"]));`,
    `export const a = ${post}${guard}.handler(async (call) => { const { data } = call; return run(data); });`,
    `export const a = ${post}${guard}.handler((call) => run(call));`,
    `export const a = ${post}${guard}.handler(function ({ data }) { return run(data); });`,
    `export const a = ${post}${guard}.handler(run);`,
    `export const a = createServerFn()${guard}.handler(({ data }) => run(data));`,
    `const expose = (run) => ${post}${guard}.handler(() => run());`,
    `const a = ${post}${guard}.handler(() => run());`,
    `export const a = ${post}${guard};`,
    `export const a = ${post}${guard}.handler(() => run()).other();`,
    `export const a = createServerFn({ method: "POST", label: "GET" })${guard}.handler(run);`,
  ])
    expect(functions(source)).toHaveLength(1);
});
