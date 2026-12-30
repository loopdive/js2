// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { commandStages, CommandWrites } from "../src/cli-command-store.js";
import { compileMulti } from "../src/index.js";
import { CheckedMagnitudes } from "../src/ir/analysis/checked-magnitudes.js";
import { observingBound } from "../src/ir/analysis/observed-bound.js";
import { asValueId, type IrInstr } from "../src/ir/core/nodes.js";
import { readingOf, usersIn } from "../src/ir/packed/reading.js";
import { definitionsIn } from "../src/ir/packed/definitions.js";
import { storeOptimization } from "../src/ir/prepared-program/optimization-store.js";
import * as middle from "../src/ir/prepared-program/program-middleend-ir.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { bin, F64, fn, ifStmt } from "./helpers/slot-ir.js";

const checking = preparedValidationEnabled();
beforeEach(() => setPreparedValidation(false));
afterEach(() => {
  setPreparedValidation(checking);
  vi.restoreAllMocks();
});

function checkMagnitude(absolute: boolean) {
  const value = { kind: "f64", value: 42 } as const;
  const abs: IrInstr = { kind: "unary", op: "f64.abs", rand: asValueId(90), result: asValueId(1), resultType: F64 };
  const body = fn([
    ...(absolute ? [abs] : []),
    { kind: "const", value, result: asValueId(2), resultType: F64 },
    bin(3, "f64.lt", absolute ? 1 : 90, 2),
    ifStmt(3, [bin(4, "f64.le", 90, 2)]),
  ]);
  return observingBound(value, () => {
    const checked = new CheckedMagnitudes(body, definitionsIn(body), new Map(), () => undefined);
    return checked.at(asValueId(4), asValueId(90));
  });
}

it("reads the limit for abs checks, leaving unrelated comparisons independent of its value", () => {
  const ordinary = checkMagnitude(false);
  expect(ordinary.result).toBeUndefined();
  expect(ordinary.bound?.literal.value).toBe(42);
  const magnitude = checkMagnitude(true);
  expect(magnitude.result).toBe(42);
  expect(magnitude.bound).toBeUndefined();
});

const entry = "./app.js";
async function build(text: string) {
  const optimize = vi.spyOn(middle, "optimizePreparedIrProgramIr").mockClear();
  const result = await compileMulti({ [entry]: text }, entry, {
    target: "linear",
    environment: "wasi",
    laneWidth: "open",
    optimize: false,
    performanceReport: false,
    runtimeEvalProvider: false,
  });
  expect(result.success, JSON.stringify(result.errors)).toBe(true);
  return { runs: optimize.mock.calls.length, binary: Buffer.from(result.binary!) };
}

function project() {
  const records = new Map<string, Buffer>();
  const address = (name: string, key: string | Uint8Array) => name + ":" + Buffer.from(key).toString("hex");
  return {
    records,
    async run(text: string, publish = true) {
      const batch = new CommandWrites();
      const stages = commandStages(
        (name) =>
          batch.stage({
            read: (key) => records.get(address(name, key)),
            write: (key, value) => records.set(address(name, key), Buffer.from(value)),
          }),
        Uint8Array.of(1),
        text,
      );
      batch.register(storeOptimization(stages.optimization));
      try {
        const result = await build(text);
        batch.prepare(true);
        batch.close(publish);
        const expected = await build(text);
        expect(result.binary.equals(expected.binary), text).toBe(true);
        return result.runs;
      } finally {
        batch.close(false);
      }
    },
  };
}

const program = (op: string, n: number, a = 2) => `let x=+Date.now();if(x${op}${n})x=${a};console.log(x)`;

// The process interns constants across builds. Use a fresh range per case so
// the previous test cannot introduce an equality with an existing constant.
it.each([
  { a: ">", b: "<", base: 6300 },
  { a: ">=", b: "<=", base: 6400 },
  { a: "<", b: ">", base: 6500 },
])("retains both $a and $b programs and rechecks the surrounding code", async ({ a, b, base }) => {
  const { run, records } = project();
  const runs = [];
  for (const [i, op] of [a, b, a, b, a, b].entries()) runs.push(await run(program(op, base + i)));
  expect(runs).toEqual([1, 1, 0, 0, 0, 0]);
  expect(records.size).toBe(2);
  const previous = new Map(records);
  expect(await run(program(b, base + 6, 8), false)).toBe(1);
  expect(records).toEqual(previous);
  expect(await run(program(b, base + 7))).toBe(0);
  expect(await run(program(b, base + 8, 8))).toBe(1);
  expect(await run(program(a, base + 9))).toBe(0);
  expect(records.size).toBe(2);
});

it("preserves the other length when both slots are occupied and recovers after corruption", async () => {
  const { run, records } = project();
  for (const [i, op] of [">", ">=", ">", ">="].entries()) await run(program(op, 5710 + i));
  expect(records.size).toBe(2);
  expect(await run(program("<", 5714))).toBe(1);
  expect(await run(program(">=", 5715))).toBe(0);
  for (const [key, bytes] of records) records.set(key, bytes.subarray(0, 40));
  expect(await run(program("<", 5716))).toBe(1);
  expect(await run(program(">", 5717))).toBe(1);
  expect(records.size).toBe(2);
});

it("restores both packed views after an interrupted observation", () => {
  const body = fn([{ kind: "const", value: { kind: "f64", value: 22 }, result: asValueId(1), resultType: F64 }]);
  const original = readingOf(body);
  const uses = usersIn(body);
  expect(() =>
    observingBound({ kind: "f64", value: 22 }, () => {
      expect(readingOf(body)).not.toBe(original);
      expect(usersIn(body)).not.toBe(uses);
      throw new Error("interrupt");
    }),
  ).toThrow("interrupt");
  expect(readingOf(body)).toBe(original);
  expect(usersIn(body)).toBe(uses);
});

it("keeps the first comparison proof private until publication", async () => {
  const { run, records } = project();
  expect(await run(program(">", 6600), false)).toBe(1);
  expect(records.size).toBe(0);
  expect(await run(program(">", 6601))).toBe(1);
  expect(await run(program(">", 6602))).toBe(0);
  expect(await run(program(">", 6603, 6603))).toBe(1);
  expect(await run(program(">", 6604, 6603))).toBe(1);
});
