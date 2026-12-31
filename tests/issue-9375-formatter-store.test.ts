// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, expect, it, vi } from "vitest";
import { useFunctionStore, type FunctionStore } from "../src/ir/function-objects/function-stage.js";
import * as hosted from "../src/frontend/builtins/build-ir.js";
import { prepareNumberFormatRuntimeSupport } from "../src/frontend/builtins/prepare-number-format.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { prepareIrProgramSources } from "../src/ir/prepared-program/program-source.js";
import { assertIrRuntimeSupport } from "../src/ir/program/runtime-support.js";
import { loweringTrace } from "../src/ir/lowering/lowering-trace.js";
import { irString } from "../src/ir/core/types.js";
import { sourceInput } from "./helpers/typed-program-fixtures.js";

const checking = preparedValidationEnabled();
afterEach(() => {
  useFunctionStore(undefined);
  setPreparedValidation(checking);
  vi.restoreAllMocks();
});

function fixture() {
  setPreparedValidation(false);
  const lower = vi.spyOn(hosted, "buildSelfHostedIrBody");
  const saved = new Map<string, Uint8Array>();
  const store: FunctionStore = {
    read: (key) => saved.get(Buffer.from(key).toString("base64")),
    write(key, bytes) {
      saved.set(Buffer.from(key).toString("base64"), bytes);
    },
  };
  return { lower, saved, store };
}

function prepare(store?: FunctionStore, offset = 0, dependency = false) {
  useFunctionStore(undefined);
  const files: Record<string, string> = {
    "./entry.ts": 'export function main(n:number):number {return ("v="+n.toString()).length;}',
  };
  if (dependency) {
    files["./extra.ts"] = "export const num=5;";
    files["./entry.ts"] =
      'import {num} from "./extra"; export function main(n:number):number {return ("v="+(n+num).toString()).length;}';
  }
  const policy = { backend: "wasmgc", target: "standalone", stringConst: { storage: "native" } } as const;
  const source = prepareIrProgramSources({ ...sourceInput(files), policy });
  if (source.kind !== "prepared") throw new Error(source.detail);
  const allocations = source.allocations;
  for (let i = 0; i < offset; i++) allocations.fresh("string", irString);
  useFunctionStore(store);
  const support = prepareNumberFormatRuntimeSupport(source, policy)!;
  assertIrRuntimeSupport({ ...source, allocations: allocations.snapshot() }, support);
  return { support, sites: allocations.snapshot() };
}

it("reuses the verified formatter with a new owner, scratch type, kernel targets and allocation sites", () => {
  const { store, lower, saved } = fixture();
  const first = prepare(store);
  expect(saved.size).toBe(1);
  expect(lower).toHaveBeenCalledOnce();
  const second = prepare(store, 13, true);
  expect(lower).toHaveBeenCalledOnce();
  expect(second.support.batches[0]!.sourceId).not.toEqual(first.support.batches[0]!.sourceId);
  expect(second).toStrictEqual(prepare(undefined, 13, true));
  expect(prepare(store)).toStrictEqual(first);
});

it("rebuilds damaged formatter bytes and checks the stored IR against the producer under validation", () => {
  const { store, lower, saved } = fixture();
  const first = prepare(store);
  const [key] = saved.keys();
  saved.set(key!, new Uint8Array(64));
  expect(prepare(store)).toStrictEqual(first);
  expect(lower).toHaveBeenCalledTimes(2);
  setPreparedValidation(true);
  expect(prepare(store)).toStrictEqual(first);
  expect(lower).toHaveBeenCalledTimes(3);
});

it("records source positions even after the formatter was cached", () => {
  const { store, lower } = fixture();
  prepare(store);
  loweringTrace.record(() => prepare(store), { placesCode: true });
  expect(lower).toHaveBeenCalledTimes(2);
});
