// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9356: a program built with `JS2WASM_IR_CHECK_PROOFS=1` ends with a trap where a proof of the compiler is wrong, and
 * answers what the JS engine does where all of them hold. The mocks below make the compiler prove what does not hold.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import type { IntegerRange } from "../src/ir/analysis/integer-range.js";
import { expected, runProgram, type ProgramTarget } from "./helpers/prepared-program-answers.js";

/** What the compiler believes: the range of an operator's answers, or that every index names an element. */
interface WrongProof {
  readonly operator?: string;
  readonly range?: IntegerRange;
  readonly everyIndex?: true;
}

const believed = vi.hoisted(() => ({ proof: {} as WrongProof }));

vi.mock("../src/ir/analysis/operator-ranges.js", async (load) => {
  const actual = await load<typeof import("../src/ir/analysis/operator-ranges.js")>();
  const binaryRange: typeof actual.binaryRange = (operation, ...operands) =>
    operation.op === believed.proof.operator ? believed.proof.range : actual.binaryRange(operation, ...operands);
  return { ...actual, binaryRange };
});

vi.mock("../src/ir/dynamic/source-number-vectors.js", async (load) => {
  const actual = await load<typeof import("../src/ir/dynamic/source-number-vectors.js")>();
  const sourceNumberVectors: typeof actual.sourceNumberVectors = (program) => {
    const vectors = actual.sourceNumberVectors(program);
    return { ...vectors, hasElement: (access) => believed.proof.everyIndex ?? vectors.hasElement(access) };
  };
  return { ...actual, sourceNumberVectors };
});

const product = (min: number, max: number): WrongProof => ({ operator: "f64.mul", range: { min, max } });
const everyIndex: WrongProof = { everyIndex: true };

/** Statements that rest on a proof, and what is wrong to believe about them. */
const STATEMENTS: Readonly<Record<string, readonly [string, WrongProof]>> = {
  "a number above its range": ["n = (n + i * i) | 0;", product(0, 10)],
  "a number below its range": ["n = (n + i * i) | 0;", product(1, 100)],
  "a fraction with a range": ["n = n + i * 0.5;", product(0, 100)],
  "a negative zero with a range": ["n = n + i * -3;", product(-100, 0)],
  "an i32 above its range": ["n = (n + (WORDS[i] & 7)) | 0;", { operator: "js.bitand", range: { min: 0, max: 3 } }],
  "an i32 below its range": ["n = (n + (WORDS[i] & 7)) | 0;", { operator: "js.bitand", range: { min: 1, max: 7 } }],
  "a remainder above its range": ["n = (n + i * 7) % 5;", { operator: "i64.rem_s", range: { min: 0, max: 1 } }],
  "a read behind an array": ["n = (n + a[i + 1]) | 0;", everyIndex],
  "a read behind a typed array": ["n = (n + (WORDS[i + 1] | 0)) | 0;", everyIndex],
  "a read in front of a typed array": ["n = (n + (WORDS[i - 1] | 0)) | 0;", everyIndex],
  "a read between two elements": ["n = (n + (WORDS[i / 2] | 0)) | 0;", everyIndex],
  "a store behind an array": ["a[i + 1] = 3;", everyIndex],
  "a store behind a typed array": ["WORDS[i + 1] = 3;", everyIndex],
};

const programOf = (statements: string): string =>
  `const WORDS = new Int32Array(9); export function run() { let n = 0; const a = [];
    for (let i = 0; i < 9; i++) { a.push(i); WORDS[i] = i; }
    for (let i = 0; i < 9; i++) { ${statements} }
    return n; }`;

const TARGETS: readonly ProgramTarget[] = ["standalone", "linear"];

describe.each(TARGETS)("#9356 a program that checks what the compiler has proven, on %s", (target) => {
  const run = async (source: string) =>
    (await runProgram(typedEntryProgram(source, [{ name: "run", arity: 0 }]), ["run"], { target })).values;

  beforeEach(() => void vi.stubEnv("JS2WASM_IR_CHECK_PROOFS", "1"));
  afterEach(() => {
    vi.unstubAllEnvs();
    believed.proof = {};
  });

  it.each(Object.entries(STATEMENTS))("answers what the JS engine does without %s", async (_name, [statement]) => {
    const source = programOf(statement);
    expect(await run(source)).toEqual([expected(source)]);
  });

  it("lets a negative zero pass where nothing tells it from 0", async () => {
    const source = programOf("n = (n + (((i & 1) * -1) | 0)) | 0;");
    expect(await run(source)).toEqual([expected(source)]);
  });

  it.each(Object.entries(STATEMENTS))("ends at %s", async (_name, [statement, proof]) => {
    believed.proof = proof;
    await expect(run(programOf(statement))).rejects.toThrow("unreachable");
  });
});
