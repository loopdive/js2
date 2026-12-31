// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, expect, it } from "vitest";
import { emitBinary } from "../src/emit/binary.js";
import { acceptPreparedIrProgram, emitAcceptedIrProgram } from "../src/ir/prepared-program/program-consumer.js";
import { replayOptions } from "./helpers/ir-whole-program-replay.js";
import { gcModule } from "./helpers/gc-module.js";
import { requireProgram, sourceInput } from "./helpers/typed-program-fixtures.js";
import { physicalAbi } from "../src/ir/program/physical-abi.js";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";

const checking = preparedValidationEnabled();
afterEach(() => setPreparedValidation(checking));

it("shares only the checked immutable plan of the exact issued program", () => {
  setPreparedValidation(false);
  const program = requireProgram(prepareWholeIrProgram(sourceInput()));
  const first = physicalAbi(program);
  const second = physicalAbi(program);
  const id = program.abi.entries[0]!.plan.id;
  expect(first.get(id)).toBe(program.abi.entries[0]!.plan);
  const intent = first.get(id)!.intent;
  if (intent.kind !== "callable") throw new Error("expected a callable declaration");
  expect(Object.isFrozen(intent.signature.params)).toBe(true);
  expect(Object.isFrozen(intent.signature.results)).toBe(true);
  expect(Object.isFrozen(first.get(id)!.order)).toBe(true);
  expect(first.get(id)).toBe(second.get(id));
  first.sealPlan();
  expect(second.planningSealed).toBe(false);
  second.sealPlan();
  setPreparedValidation(true);
  const checked = physicalAbi(program);
  checked.sealPlan();
  expect(checked.get(id)).not.toBe(first.get(id));
  expect(checked.entries()).toStrictEqual(second.entries());
});

it("checks a new description on every use, including later mutations", () => {
  setPreparedValidation(false);
  const program = requireProgram(prepareWholeIrProgram(sourceInput()));
  const entries = [...program.abi.entries];
  const copy = { ...program, abi: { ...program.abi, entries } };
  const fresh = physicalAbi(copy);
  expect(fresh.get(entries[0]!.plan.id)).not.toBe(entries[0]!.plan);
  fresh.sealPlan();
  entries.push(entries[0]!);
  expect(() => physicalAbi(copy)).toThrow(/planned more than once/);
  physicalAbi(program).sealPlan();
});

it.each([false, true])("repeats emission with independent global and frame indices (async %s)", (asyncFrame) => {
  setPreparedValidation(false);
  const input = sourceInput({
    "./base.ts": "export let a: number = 4; export function add(n: number): number { return n + a; }",
    "./entry.ts": !asyncFrame
      ? 'import {add} from "./base"; export function run(n:number):number{return add(n)}'
      : 'import { add } from "./base"; export async function run(n:number):Promise<number>{const x=await (n+1); return add(x)}',
  });
  const policy = { target: "host", backend: "wasmgc" } as const;
  const program = requireProgram(
    prepareWholeIrProgram({
      ...input,
      policy,
      runtimePolicies: asyncFrame ? [policy] : [policy, { ...policy, backend: "linear" }],
    }),
  );
  function emit(backend: "linear" | "wasmgc") {
    const accepted = acceptPreparedIrProgram(program, replayOptions(backend));
    if (accepted.kind !== "accepted") throw new Error(JSON.stringify(accepted));
    return emitBinary(gcModule(emitAcceptedIrProgram(accepted).module));
  }
  const first = emit("wasmgc");
  const second = asyncFrame ? undefined : emit("linear");
  expect(emit("wasmgc")).toEqual(first);
  setPreparedValidation(true);
  if (!asyncFrame) expect(emit("linear")).toEqual(second);
  expect(emit("wasmgc")).toEqual(first);
});
