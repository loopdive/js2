// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #5092 — conditional expressions whose arms are of different primitive types: each arm keeps its own type, and only the
// chosen one runs.

import { describe, expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { compile, compileMulti, type CompileResult } from "../src/index.js";
import { lowerFunctionAstToIr } from "../src/ir/from-ast.js";
import { JS_TAG_IDS } from "../src/ir/js-tag-domain.js";
import { forEachInstrDeep, irDynamic, type IrFunction, type IrInstrBox, type IrInstrIf } from "../src/ir/nodes.js";
import { ts } from "../src/ts-api.js";
import { allAnswers } from "./helpers/both-answers.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("issue-5092-ir-mixed-primitive-conditional");

const ELIGIBLE_NAMES = ["numberString", "booleanString", "numberBoolean"] as const;
const ELIGIBLE_SOURCE = `
  export function numberString(c: boolean): number {
    const value = c ? 7 : "s";
    return "" + value === (c ? "7" : "s") ? 1 : 0;
  }
  export function booleanString(c: boolean): number {
    const value = c ? true : "s";
    return "" + value === (c ? "true" : "s") ? 1 : 0;
  }
  export function numberBoolean(c: boolean): number {
    const value = c ? 7 : true;
    return +value === (c ? 7 : 1) ? 1 : 0;
  }
`;
const CONSUMER_SOURCE = `
  export function asString(c: boolean): number {
    return String(c ? 7 : "s") === (c ? "7" : "s") ? 1 : 0;
  }
  export function asNumber(c: boolean): number {
    return Number(c ? 7 : true);
  }
  export function typeName(c: boolean): number {
    return typeof (c ? 7 : "s") === (c ? "number" : "string") ? 1 : 0;
  }
`;

// `typeof` reads the arms' real primitive kinds. An `as` assertion is not runtime evidence, so
// each forged spelling below has to answer exactly what Node answers.
const TYPEOF_CODE = `return t === "number" ? 1 : t === "string" ? 2 : t === "boolean" ? 3 : 0;`;
const FORGED_TYPEOF_SOURCE = `
  export function forgedInline(c: boolean): number {
    const t = typeof ((c ? 7 : "s") as number | boolean);
    ${TYPEOF_CODE}
  }
  export function forgedOnLocal(c: boolean): number {
    const v = c ? 7 : "s";
    const t = typeof (v as number | boolean);
    ${TYPEOF_CODE}
  }
  export function forgedThroughLocal(c: boolean): number {
    const v = c ? true : "s";
    const w = v as number | string;
    const t = typeof w;
    ${TYPEOF_CODE}
  }
  export function honestTypeof(c: boolean): number {
    const t = typeof (c ? 7 : "s");
    ${TYPEOF_CODE}
  }
`;
/** `1` number · `2` string · `3` boolean — the answer Node gives for each arm. */
const FORGED_TYPEOF_EXPECTED: ReadonlyArray<readonly [string, number, number]> = [
  ["forgedInline", 1, 2],
  ["forgedOnLocal", 1, 2],
  ["forgedThroughLocal", 3, 2],
  ["honestTypeof", 1, 2],
];

function expectSuccess(result: CompileResult, label: string): void {
  expect(
    result.success,
    `${label} failed:\n${result.errors.map((error) => `${error.severity}: ${error.message}`).join("\n")}`,
  ).toBe(true);
}

async function compileTracked(source: string, fileName: string): Promise<CompileResult> {
  return compile(source, { fileName, target: "standalone" } as never);
}

async function instantiate(result: CompileResult): Promise<Record<string, Function>> {
  const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
  return instance.exports as Record<string, Function>;
}

function nestedInstructions(fn: IrFunction): { ifs: IrInstrIf[]; boxes: IrInstrBox[]; selects: number } {
  const ifs: IrInstrIf[] = [];
  const boxes: IrInstrBox[] = [];
  let selects = 0;
  for (const block of fn.blocks) {
    for (const root of block.instrs) {
      forEachInstrDeep(root, (instr) => {
        if (instr.kind === "if") ifs.push(instr);
        if (instr.kind === "box") boxes.push(instr);
        if (instr.kind === "select") selects++;
      });
    }
  }
  return { ifs, boxes, selects };
}

describe("#5092 conditional arms of different primitive types", () => {
  it("each arm keeps its type", async () => {
    const result = await compileTracked(ELIGIBLE_SOURCE, "issue-5092-eligible.ts");
    expectSuccess(result, "mixed primitive denominator");

    const exports = await instantiate(result);
    for (const name of ELIGIBLE_NAMES) {
      const probe = exports[name] as (condition: number) => number;
      expect(probe(1), `${name}(true)`).toBe(1);
      expect(probe(0), `${name}(false)`).toBe(1);
    }
  });

  it("emits one lazy if with honest per-arm box tags and no eager select", () => {
    const analysis = analyzeSource(`
      export function choose(c: boolean): number | string { return c ? 7 : "s"; }
    `);
    const declaration = analysis.sourceFile.statements.find(ts.isFunctionDeclaration);
    if (!declaration) throw new Error("missing choose declaration");
    const fn = lowerFunctionAstToIr(declaration, {
      ownerUnitId: identities.next("choose").unitId,
      exported: true,
      checker: analysis.checker,
      returnTypeOverride: irDynamic(),
      resolver: { resolveDynamic: () => ({ kind: "externref" }) },
    }).main;
    const instructions = nestedInstructions(fn);

    expect(instructions.ifs).toHaveLength(1);
    expect(instructions.selects).toBe(0);
    expect(instructions.ifs[0]!.resultType).toEqual(irDynamic());
    expect(instructions.ifs[0]!.then.filter((instr) => instr.kind === "box")).toEqual([
      expect.objectContaining({ toType: irDynamic(JS_TAG_IDS.NumberF64) }),
    ]);
    expect(instructions.ifs[0]!.else.filter((instr) => instr.kind === "box")).toEqual([
      expect.objectContaining({ toType: irDynamic(JS_TAG_IDS.String) }),
    ]);
    expect(instructions.boxes).toHaveLength(2);
  });

  it("preserves String, Number, and typeof consumers on both arms", async () => {
    const result = await compileTracked(CONSUMER_SOURCE, "issue-5092-consumers.ts");
    expectSuccess(result, "mixed primitive consumers");

    const exports = await instantiate(result);
    expect((exports.asString as (condition: number) => number)(1)).toBe(1);
    expect((exports.asString as (condition: number) => number)(0)).toBe(1);
    expect((exports.asNumber as (condition: number) => number)(1)).toBe(7);
    expect((exports.asNumber as (condition: number) => number)(0)).toBe(1);
    expect((exports.typeName as (condition: number) => number)(1)).toBe(1);
    expect((exports.typeName as (condition: number) => number)(0)).toBe(1);
  });

  it.each([
    [
      "nullable",
      `export function pick(c: boolean, n: number | null): string { const v = c ? n : "s"; return "" + v; }`,
    ],
    ["bigint", `export function pick(c: boolean, n: bigint): string { const v = c ? n : "s"; return "" + v; }`],
    ["any", `export function pick(c: boolean, n: any): string { const v = c ? n : "s"; return "" + v; }`],
    ["unknown", `export function pick(c: boolean, n: unknown): string { const v = c ? n : "s"; return "" + v; }`],
    [
      "generic",
      `export function pick<T extends number>(c: boolean, n: T): string { const v = c ? n : "s"; return "" + v; }`,
    ],
    [
      "object",
      `export function pick(c: boolean, n: { value: number }): string { const v = c ? n : "s"; return "" + v; }`,
    ],
    [
      "property",
      `export function pick(c: boolean, n: { value: number }): string { const v = c ? n.value : "s"; return "" + v; }`,
    ],
    [
      "call",
      `function side(): number { return 1; } export function pick(c: boolean): string { const v = c ? side() : "s"; return "" + v; }`,
    ],
    [
      "assignment",
      `export function pick(c: boolean, n: number): string { const v = c ? (n = 1) : "s"; return "" + v; }`,
    ],
    [
      "nested closure",
      `export function pick(c: boolean): string { const nested = () => c ? 1 : "s"; return "" + nested(); }`,
    ],
  ])("answers as Node does for the %s form", async (label, source) => {
    const operand =
      ({ object: { value: 3 }, property: { value: 3 }, bigint: 3n } as Record<string, unknown>)[label] ?? 3;
    for (const condition of [true, false]) {
      const { js2, node } = await allAnswers(source, condition, operand);
      expect(js2).toEqual(node);
    }
  });

  it.each([
    ["at the top level", `const value = true ? 1 : "s"; export function read(): string { return "" + value; }`],
    [
      "in a method",
      `class Box { pick(c: boolean): string { const v = c ? 1 : "s"; return "" + v; } }
       export function read(): string { return new Box().pick(true) + new Box().pick(false); }`,
    ],
  ])("answers as Node does %s", async (_, source) => {
    const { js2, node } = await allAnswers(source);
    expect(js2).toEqual(node);
  });

  it("answers right with the condition in another file", async () => {
    const files = {
      "main.ts": `import { flag } from "./flag"; export function pick(): number { const v = flag ? 1 : "s"; return v === 1 ? 1 : 0; }`,
      "flag.ts": `export const flag: boolean = true;`,
    };
    const result = await compileMulti(files, "main.ts", {});
    expectSuccess(result, "a condition from another file");
    expect((await instantiate(result)).pick!()).toBe(1);
  });

  it("answers typeof from the arms' real kinds, not a forged assertion", async () => {
    const result = await compileTracked(FORGED_TYPEOF_SOURCE, "issue-5092-forged-typeof.ts");
    expectSuccess(result, "forged-assertion typeof");

    const exports = await instantiate(result);
    for (const [name, whenTrue, whenFalse] of FORGED_TYPEOF_EXPECTED) {
      const probe = exports[name] as (condition: number) => number;
      expect(probe(1), `${name}(true)`).toBe(whenTrue);
      expect(probe(0), `${name}(false)`).toBe(whenFalse);
    }
  });
});
