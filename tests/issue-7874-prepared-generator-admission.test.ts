// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7874 — a sync generator function compiles into the standalone Prepared program as a native generator frame
// (§27.5): a call runs FunctionDeclarationInstantiation and answers the generator object, and no body statement runs
// before the first resume. The generator object has no `next` yet (#7851), so these programs observe the call only.
// Each compile takes seconds, so the sub-checks are batched.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  abortBodies,
  abortsAtRunTime,
  preparedOptions,
  refusal,
  runPrepared,
} from "./helpers/prepared-node-agreement.js";
import { generatorAbi } from "../src/ir/analysis/generator-plan-abi.js";
import { canonicalPromiseAbi } from "../src/ir/analysis/promise-plan-abi.js";
import type { IrAsyncPlan } from "../src/ir/core/async-plan.js";
import { irVal } from "../src/ir/core/types.js";
import { callablePlanAbi, callablePlanAbiMismatch } from "../src/ir/program/callable-results.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 180_000;

/** `program` returns where `check` holds and throws where its negation is asserted, so the check can fail. */
async function holds(program: string, check: string): Promise<void> {
  expect(await runPrepared(`${program}\nif (!(${check})) throw 1;`)).toBe("returned");
  expect(await runPrepared(`${program}\nif (${check}) throw 1;`)).toBe("threw");
}

describe("#7874 generator admission on the standalone Prepared path", () => {
  it(
    "a call answers the generator object and runs no body statement, directly and through a function value",
    async () =>
      holds(
        `var ran = 0;
export function* g(a) { ran = 1; yield a; return a; }
export function* tail() { ran = 2; yield 1; }
export function* none() { ran = 3; }
var direct = g(1);
var value = tail;
var called = value();
none();`,
        `ran === 0 && typeof direct === "object" && typeof called === "object"`,
      ),
    SLOW,
  );

  it(
    "a generator that yields and returns numbers binds the lane's number box and undefined without a body use",
    async () =>
      holds(
        `var ran = 0;
export function* numbers() { ran = 1; yield 1; yield 2; return 3; }
numbers();`,
        `ran === 0`,
      ),
    SLOW,
  );

  it(
    "a body the frame cannot hold is refused by name: by the producer, or as the generator's abort body at its call",
    async () => {
      const producer = "generator-plan producer cannot represent the complete body of g";
      expect(await refusal(`export function* g(a) { if (a) { yield 1; } } g(1);`)).toContain(producer);
      expect(await refusal(`export function* g(a) { yield* [1, 2]; } g(1);`)).toContain(producer);
      expect(await refusal(`export function* g(a = 1) { yield a; } g();`)).toContain(producer);
      const sent = `export function* g() { var x = yield 1; return x; }`;
      const name = "ir/from-ast: unsupported expression kind YieldExpression in g";
      expect(await refusal(`${sent} g();`)).toContain(name);
      // A lowering refusal the generator owns leaves it without a frame, as before #7874: the program compiles, a
      // program that never calls the generator runs to its end, and the call is the abort.
      expect(await abortBodies(`${sent} g();`)).toEqual([`g: ${name}`]);
      expect(await runPrepared(`var ran = 0; ${sent} ran = 1; if (ran !== 1) throw 1;`)).toBe("returned");
      // node runs the declaration without its `export`, which a function body does not parse.
      await abortsAtRunTime(`${sent} g();`, preparedOptions(), undefined, (body) =>
        new Function(body.replace("export ", ""))(),
      );
    },
    SLOW,
  );

  it(
    "an exported generator with an empty body keeps its abort body, so its module still compiles and runs",
    async () => {
      const empty = "ir/from-ast: Phase 1 expects at least 1 statement in";
      expect(await abortBodies(`var count = 0; export function* g() {} count += 1; if (count !== 1) throw 1;`)).toEqual(
        [`g: ${empty} g`],
      );
      expect(
        await runPrepared(`var count = 0; export default function* () {} if (true) { count += 1; }
if (count !== 1) throw 1;`),
      ).toBe("returned");
    },
    SLOW,
  );

  it(
    "a generator declaration that is not an export, and an async generator, keep their presentation refusal",
    async () => {
      const presentation = "complete synchronous numeric or Boolean function declarations are required";
      expect(await refusal(`function* g() { yield 1; } g();`)).toContain(presentation);
      expect(await refusal(`export async function* g() { yield 1; } g();`)).toContain(presentation);
    },
    SLOW,
  );
});

describe("#7874 the callable contract carries its owner's plan ABI", () => {
  const F64 = irVal({ kind: "f64" });
  const plan = (kind: IrAsyncPlan["kind"]) =>
    (kind === "generator"
      ? { kind, abi: generatorAbi(F64) }
      : { kind, abi: canonicalPromiseAbi(F64) }) as unknown as IrAsyncPlan;

  it("a generator owner declares the generator ABI, an async owner the Promise ABI, any other none", () => {
    expect(callablePlanAbi(plan("generator"))).toEqual({ generator: generatorAbi(F64) });
    expect(callablePlanAbi(plan("async-function"))).toEqual({ promise: canonicalPromiseAbi(F64) });
    expect(callablePlanAbi(undefined)).toEqual({});
  });

  it("a contract with another ABI, a second ABI or none contradicts its owner", () => {
    const generator = callablePlanAbi(plan("generator"));
    const promise = callablePlanAbi(plan("async-function"));
    expect(callablePlanAbiMismatch(generator, plan("generator"))).toBe(false);
    expect(callablePlanAbiMismatch(promise, plan("async-function"))).toBe(false);
    expect(callablePlanAbiMismatch({}, undefined)).toBe(false);
    expect(callablePlanAbiMismatch({ generator: generatorAbi(null) }, plan("generator"))).toBe(true);
    expect(callablePlanAbiMismatch(promise, plan("generator"))).toBe(true);
    expect(callablePlanAbiMismatch({ ...generator, ...promise }, plan("generator"))).toBe(true);
    expect(callablePlanAbiMismatch({}, plan("generator"))).toBe(true);
    expect(callablePlanAbiMismatch(generator, undefined)).toBe(true);
  });
});
