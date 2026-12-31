// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10711) What is known of each function: kept while there are few, forgotten between two functions of a large program.
import { queryObjects } from "node:v8";
import { afterEach, expect, it } from "vitest";
import { forgetManyAnswers, KnownByFunction, rememberedByFunction } from "../src/ir/analysis/function-answers.js";
import type { IrFunction } from "../src/ir/core/nodes.js";
import { PackedFunction } from "../src/ir/packed/packed-function.js";
import { subscribePreparedIrProgram } from "../src/ir/prepared-program/program-observation.js";
import { compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";

/** As many answers as `forgetManyAnswers` lets stand. */
const MANY = 2_000;
const empty = (): IrFunction => ({ name: "probe", blocks: [] }) as unknown as IrFunction;

let unsubscribe = () => {};
afterEach(() => unsubscribe());

it("keeps few answers and computes many again", () => {
  let asked = 0;
  const nameOf = rememberedByFunction(({ name }) => {
    asked++;
    return name;
  });
  const fn = empty();
  const ask = () => expect(nameOf(fn)).toBe("probe");
  ask();
  forgetManyAnswers();
  ask();
  expect(asked).toBe(1);
  const others = Array.from({ length: MANY }, empty);
  others.forEach(nameOf);
  forgetManyAnswers();
  ask();
  expect(asked).toBe(MANY + 2);
});

it("keeps the answers of two tables apart", () => {
  const [one, other] = [new KnownByFunction<number>(), new KnownByFunction<number>()];
  const fn = empty();
  one.set(fn, 1);
  other.set(fn, 2);
  one.forget(fn);
  expect(one.get(fn)).toBeUndefined();
  expect(other.get(fn)?.known).toBe(2);
});

it("does not hold the packed form of every function of a large program", async () => {
  const count = 2_100;
  const source = Array.from({ length: count }, (_, i) => `export function f${i}() {}`).join("\n");
  let alive = Infinity;
  unsubscribe = subscribePreparedIrProgram(({ phase }) => {
    if (phase === "accepted") alive = queryObjects(PackedFunction, { format: "count" }) as number;
  });
  const result = await compileMultiAfterRpc({ "main.js": source }, "main.js", {
    target: "standalone",
    allowJs: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  expect(result.success).toBe(true);
  expect(alive).toBeLessThan(count / 2);
});
