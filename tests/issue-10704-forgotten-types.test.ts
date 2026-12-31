// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10704) The type flow of a large program holds a gigabyte. Once the program is lowered, nothing keeps it.
import { queryObjects } from "node:v8";
import { afterEach, expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { ownChecker } from "../src/checker/own-checker.js";
import { ProgramFlow } from "../src/ir/analysis/object-flow/program-flow.js";
import { subscribePreparedIrProgram } from "../src/ir/prepared-program/program-observation.js";
import { compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";

const LIBRARY =
  "export class Pair { constructor(value) { this.value = value; } sum() { return this.value + this.value; } }";
const ENTRY =
  'import { Pair } from "./pair.js"; for (let i = 0; i < 3; i++) console.log(new Pair(i).sum(), { x: i, y: "a" }.y);';
/** As long as a program has to be before it pays to forget. */
const PADDING = `/*${"-".repeat(250_000)}*/`;

let unsubscribe = () => {};
afterEach(() => unsubscribe());

/** How many flows are alive at most once the program is prepared. */
async function flowsAlive(entry: string): Promise<number> {
  const alive: number[] = [];
  unsubscribe = subscribePreparedIrProgram(() => alive.push(queryObjects(ProgramFlow, { format: "count" }) as number));
  const result = await compileMultiAfterRpc({ "main.js": entry, "pair.js": LIBRARY }, "main.js", {
    target: "standalone",
    allowJs: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  expect(result.success).toBe(true);
  expect(alive.length).toBeGreaterThan(0);
  return Math.max(...alive);
}

it("holds no flow of a large program once it is prepared", async () => {
  expect(await flowsAlive(ENTRY + PADDING)).toBe(0);
});

it("keeps that of a small one for a retry", async () => {
  expect(await flowsAlive(ENTRY)).toBeGreaterThan(0);
});

it("finds the types again for who still asks", () => {
  const { sourceFile, program } = analyzeSource("let a = 1;", "input.js", { allowJs: true });
  let runs = 0;
  const findTypes = () => {
    runs++;
    return {
      ofValue: () => "number" as const,
      ofDeclaration: () => "number" as const,
      ofResult: () => undefined,
      holderOf: () => undefined,
      membersOf: () => undefined,
    };
  };
  const checker = ownChecker(program, sourceFile, findTypes);
  const [statement] = sourceFile.statements as unknown as [import("typescript").VariableStatement];
  const [declaration] = statement.declarationList.declarations;
  const typeName = () => checker.typeToString(checker.getTypeAtLocation(declaration!));
  expect([typeName(), typeName(), runs]).toEqual(["number", "number", 1]);
  checker.forgetTypes();
  expect([typeName(), runs]).toEqual(["number", 2]);
});
