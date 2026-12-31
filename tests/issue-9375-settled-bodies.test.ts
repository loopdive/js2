// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import {
  irGlobalBindingKey,
  irModuleGlobalRef,
  irModuleTdzGlobalBindingId,
  irSourceGlobalRef,
} from "../src/ir/abi-bindings.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import type { IrFunction, IrInstr } from "../src/ir/core/nodes.js";
import { irVal } from "../src/ir/core/types.js";
import type { PreparedComponentAbiEntry } from "../src/ir/program/abi-lookup.js";
import { preparedIrTypeKey } from "../src/ir/program/abi-signatures.js";
import { optimizeRemainingBodies } from "../src/ir/prepared-program/settled-bodies.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const ids = createTestIrFunctionIdentityFactory("settled-bodies");
const i32 = irVal({ kind: "i32" });
const value = irModuleGlobalRef(ids.sourceId, 0, "x");
const flag = irSourceGlobalRef(irModuleTdzGlobalBindingId(ids.sourceId, 0), "flag");

function initialize(target = value) {
  const b = new IrFunctionBuilder(ids.next("initialize"), []);
  b.openBlock();
  b.emitGlobalSet(target, b.emitConst({ kind: "i32", value: 1 }, i32));
  b.terminate({ kind: "return", values: [] });
  return b.finish();
}

function stub() {
  const b = new IrFunctionBuilder(ids.next("stub"), []);
  b.openBlock();
  b.terminate({ kind: "unreachable" });
  return b.finish();
}

function reader() {
  const b = new IrFunctionBuilder(ids.next("read"), [i32]);
  const cond = b.addParam("cond", i32);
  b.openBlock();
  const result = b.emitIfElseValue(
    cond,
    () => b.emitGlobalGet(value, i32),
    () => b.emitConst({ kind: "i32", value: 0 }, i32),
    i32,
  );
  b.terminate({ kind: "return", values: [result] });
  return b.finish();
}

const workOf = (functions: IrFunction[], cleaned = new WeakSet(functions)) => {
  let active: IrFunction[] = [];
  optimizeRemainingBodies(
    functions,
    cleaned,
    (fn) => fn,
    (work) => {
      active = work.slice();
    },
  );
  return active;
};

it("keeps live slots in order when some bodies have settled and others get new versions", () => {
  const first = stub(),
    a = reader(),
    middle = stub(),
    b = reader(),
    last = stub();
  const functions = [first, a, middle, b, last];
  const checked: IrFunction[] = [];
  const one = { ...a, name: "one" },
    two = { ...b, name: "two" };
  const made = stub();
  optimizeRemainingBodies(
    functions,
    new WeakSet(functions),
    (fn) => {
      checked.push(fn);
      return fn;
    },
    (work) => {
      expect(work).toEqual([a, b]);
      work.splice(0, 2, one, two, made);
    },
  );
  expect(checked).toEqual([first, middle, last]);
  expect(functions).toEqual([first, one, middle, two, last, made]);
});

it("keeps initializers for a nested read and its TDZ flag, but not a namesake from another binding", () => {
  const store = initialize(),
    setFlag = initialize(flag),
    read = reader();
  const other = initialize(irModuleGlobalRef(ids.sourceId, 1, "x"));
  const functions = [store, other, read, setFlag];
  expect(workOf(functions)).toEqual([store, read, setFlag]);
  expect(functions).toEqual([store, other, read, setFlag]);
  expect(workOf([store, other, setFlag])).toEqual([]);
});

it("keeps called functions and functions used as values even if their body is empty", () => {
  const called = stub(),
    taken = stub(),
    retired = stub();
  const b = new IrFunctionBuilder(ids.next("caller"), []);
  b.openBlock();
  b.emitCall(irUnitFuncRef(called), [], null);
  b.terminate({ kind: "return", values: [] });
  const body = b.finish();
  const closure: IrInstr = {
    kind: "closure.new",
    liftedFunc: irUnitFuncRef(taken),
    signature: { params: [], returnType: null },
    captureFieldTypes: [],
    captures: [],
    result: null,
    resultType: null,
  };
  const caller = { ...body, blocks: body.blocks.map((block) => ({ ...block, instrs: [...block.instrs, closure] })) };
  expect(workOf([called, retired, taken, caller])).toEqual([called, taken, caller]);
});

it("requires a cleaned ordinary private function", () => {
  const done = stub(),
    unclean = stub(),
    exposed = { ...stub(), exported: true },
    generator = { ...stub(), funcKind: "generator" as const };
  const list = [done, unclean, exposed, generator];
  expect(workOf(list, new WeakSet([done, exposed, generator]))).toEqual([unclean, exposed, generator]);
});

it("does not accept an unrelated replacement for an active slot", () => {
  const list = [stub(), reader(), stub()];
  expect(() =>
    optimizeRemainingBodies(
      list,
      new WeakSet(list),
      (fn) => fn,
      (work) => {
        work[0] = reader();
      },
    ),
  ).toThrow(/order of IR units/);
});

function declared(fn: IrFunction, target = value) {
  return {
    id: target.binding.bindingId,
    slotPolicy: "required",
    structuralReferenceKey: irGlobalBindingKey(target.binding),
    intent: {
      kind: "global",
      origin: "source",
      mutable: true,
      sourceId: ids.sourceId,
      unitId: fn.unitId,
      valueType: preparedIrTypeKey(i32),
    },
  } as const satisfies PreparedComponentAbiEntry;
}

function finish(fn: IrFunction, entries: PreparedComponentAbiEntry[], others: IrFunction[] = []) {
  const functions = [fn, ...others];
  optimizeRemainingBodies(
    functions,
    new WeakSet(functions),
    (body) => body,
    () => {},
    entries,
  );
  return functions[0]!;
}

it("drops a private scalar initialization after checking the original, preserving its slot and input", () => {
  const fn = initialize();
  const entry = declared(fn);
  const functions = [fn];
  const checked: IrFunction[] = [];
  optimizeRemainingBodies(
    functions,
    new WeakSet(functions),
    (body) => {
      checked.push(body);
      return body;
    },
    () => {},
    [entry],
  );
  expect(checked).toEqual([fn]);
  expect(fn.blocks[0]!.instrs).toHaveLength(2);
  expect(functions[0]).toEqual({ ...fn, valueCount: 0, blocks: [{ ...fn.blocks[0], instrs: [] }] });
});

it("keeps stores read in nested arms and keeps the corresponding initialization flag", () => {
  const fn = initialize();
  const setFlag = initialize(flag);
  expect(finish(fn, [declared(fn)], [reader()])).toBe(fn);
  expect(finish(setFlag, [declared(setFlag, flag)], [reader()])).toBe(setFlag);
});

it("keeps exported, aliased or imported storage and never erases an ABI mismatch", () => {
  const fn = initialize();
  const entry = declared(fn);
  const alias = declared(fn, flag);
  const exported = { ...alias, intent: { kind: "export", externalName: "x", targetId: entry.id } } as const;
  expect(finish(fn, [entry, exported])).toBe(fn);
  expect(finish(fn, [{ ...alias, aliasOf: entry.id }, entry])).toBe(fn);
  expect(finish(fn, [])).toBe(fn);
  expect(finish(fn, [declared(stub())])).toBe(fn);
  expect(finish(fn, [{ ...entry, structuralReferenceKey: alias.structuralReferenceKey }])).toBe(fn);
  for (const change of [
    { origin: "import" as const },
    { mutable: false },
    { capability: "dom" as const },
    { valueType: preparedIrTypeKey(irVal({ kind: "f64" })) },
  ])
    expect(finish(fn, [{ ...entry, intent: { ...entry.intent, ...change } }])).toBe(fn);
});

it("retains the entire initializer when any of its stores is externally visible", () => {
  const b = new IrFunctionBuilder(ids.next("pair"), []);
  b.openBlock();
  for (const target of [value, flag]) b.emitGlobalSet(target, b.emitConst({ kind: "i32", value: 1 }, i32));
  b.terminate({ kind: "return", values: [] });
  const fn = b.finish();
  const entries = [declared(fn), declared(fn, flag)];
  expect(finish(fn, entries).blocks[0]!.instrs).toEqual([]);
  expect(finish(fn, [...entries, { ...entries[0]!, aliasOf: flag.binding.bindingId }])).toBe(fn);
});
