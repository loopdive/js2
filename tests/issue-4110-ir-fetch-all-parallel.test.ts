// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #4110 — prepared Promise.all prefix plus numeric IR continuation. */
import { describe, expect, it } from "vitest";
import { asAsyncStateId, canonicalPromiseAbi, createIrAsyncPlan } from "../src/ir/async-plan.js";
import { ASYNC_RUNTIME_FEATURES } from "../src/ir/async-runtime-providers.js";
import { prepareSingleAwaitIrFunction } from "../src/ir/async/async-prepare-ir.js";
import {
  irCallableBindingKey,
  irSupportFuncRef,
  irUnitCallableBindingId,
  irUnitFuncRef,
} from "../src/ir/callable-bindings.js";
import { buildIrUnitInventory } from "../src/ir/identity.js";
import { asBlockId, asValueId, irVal, irVec, type IrFunction, type IrVecLayoutRef } from "../src/ir/nodes.js";
import { type PreparedComponentAbiEntry } from "../src/ir/program/abi-lookup.js";
import { irSupportTypeRef, irTypeBindingKey } from "../src/ir/abi-bindings.js";
import { ts } from "../src/ts-api.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

const EXACT_SOURCE = `
  function delay(ms: number, value: number): Promise<number> {
    return new Promise<number>((resolve) => {
      setTimeout(() => resolve(value), ms);
    });
  }

  async function fetchUser(id: number): Promise<number> {
    const value = await delay(30, id * 10);
    return value;
  }

  export async function fetchAllParallel(ids: number[]): Promise<number> {
    const pending: Promise<number>[] = [];
    for (let i = 0; i < ids.length; i++) {
      pending.push(fetchUser(ids[i]));
    }
    const results = await Promise.all(pending);
    let code = 0;
    for (let i = 0; i < results.length; i++) {
      code = code + results[i];
    }
    return code;
  }
`;

/** `EXACT_SOURCE`, and programs that differ from it in one place. */
const VARIANTS: readonly (readonly [string, string])[] = [
  ["exact", EXACT_SOURCE],
  [
    "ordinary array",
    EXACT_SOURCE.replace("const pending: Promise<number>[] = [];", "const pending: number[] = [];").replace(
      "pending.push(fetchUser(ids[i]));",
      "pending.push(ids[i]);",
    ),
  ],
  [
    "non-numeric promise array",
    EXACT_SOURCE.replace("const pending: Promise<number>[] = [];", "const pending: Promise<string>[] = [];")
      .replace("pending.push(fetchUser(ids[i]));", "pending.push(Promise.resolve(ids[i].toString()));")
      .replace("code = code + results[i];", "code = code + results[i].length;"),
  ],
  ["generic owner", EXACT_SOURCE.replace("fetchAllParallel(ids: number[])", "fetchAllParallel<T>(ids: number[])")],
  [
    "nested executable",
    EXACT_SOURCE.replace("let code = 0;", "function zero(): number { return 0; }\n    let code = zero();"),
  ],
  [
    "pre-await capture",
    EXACT_SOURCE.replace(
      "const pending: Promise<number>[] = [];",
      "const offset = 1;\n    const pending: Promise<number>[] = [];",
    ).replace("return code;", "return code + offset;"),
  ],
  [
    "multiple awaits",
    EXACT_SOURCE.replace(
      "const results = await Promise.all(pending);",
      "const results = await Promise.all(pending);\n    await Promise.resolve(0);",
    ),
  ],
  [
    "nullable vector ABI",
    EXACT_SOURCE.replace("fetchAllParallel(ids: number[])", "fetchAllParallel(ids: number[] | null)")
      .replaceAll("ids.length", "ids!.length")
      .replaceAll("ids[i]", "ids![i]"),
  ],
];

describe("#4110 fan-out with Promise.all", () => {
  itAnswersAsNode(VARIANTS.map(([title, source]) => [title, source, { fetchAllParallel: [[1, 2, 3]] }] as const));

  itAnswersAsNode([
    [
      "the first rejection reaches the caller",
      EXACT_SOURCE.replace("return value;", "if (id === 2) throw new RangeError(); return value;"),
      { fetchAllParallel: [[1, 2, 3]] },
    ],
  ]);
});

describe("#4110 target-neutral async vector evidence", () => {
  function fixture() {
    const source = ts.createSourceFile(
      "issue-4110-sidecar.ts",
      "export async function f(p: Promise<number[]>): Promise<number[]> { return await p; }",
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    const inventory = buildIrUnitInventory([source], { entrySource: source });
    const unit = inventory.terminalUnits.find((candidate) => candidate.displayName === "f")!;
    const extern = irVal({ kind: "externref" });
    const fulfilledVec = irVec(irVal({ kind: "f64" }), true);
    const unrelatedVec = irVec(irVal({ kind: "f64" }), true);
    const promise = asValueId(0);
    const carried = asValueId(1);
    const resumed = asValueId(2);
    const plan = createIrAsyncPlan({
      schemaVersion: 1,
      ownerUnitId: unit.id,
      kind: "async-function",
      abi: canonicalPromiseAbi(fulfilledVec),
      entry: asAsyncStateId(0),
      params: [
        { value: promise, type: extern },
        { value: carried, type: unrelatedVec },
      ],
      values: [
        { value: promise, type: extern },
        { value: carried, type: unrelatedVec },
        { value: resumed, type: fulfilledVec },
      ],
      spills: [{ value: carried, type: unrelatedVec, storage: "slot" }],
      states: [
        {
          id: asAsyncStateId(0),
          body: [],
          terminator: {
            kind: "suspend",
            awaited: promise,
            resume: { state: asAsyncStateId(1), value: resumed },
            rejected: { kind: "reject" },
            live: [carried],
          },
        },
        {
          id: asAsyncStateId(1),
          resume: { value: resumed, type: fulfilledVec, source: "fulfilled" },
          body: [],
          terminator: { kind: "resolve", value: carried },
        },
      ],
      handlers: [],
      runtimeIntents: ASYNC_RUNTIME_FEATURES,
    });
    const fn: IrFunction = {
      unitId: unit.id,
      name: "f",
      params: [{ value: promise, type: extern, name: "p" }],
      resultTypes: [extern],
      blocks: [{ id: asBlockId(0), blockArgs: [], blockArgTypes: [], instrs: [], terminator: { kind: "unreachable" } }],
      exported: true,
      valueCount: 3,
      funcKind: "async",
      asyncPlan: plan,
      asyncRuntime: { kind: "host-wasmgc", adapters: [], states: plan.states },
    };
    const carrier = irSupportTypeRef(unit.sourceId, "vec-carrier", "vec-carrier");
    const data = irSupportTypeRef(unit.sourceId, "vec-data", "vec-data");
    const layout: IrVecLayoutRef = { carrierType: carrier, dataType: data, lengthFieldIndex: 0, dataFieldIndex: 1 };
    const fromExtern = irSupportFuncRef(unit.sourceId, "vec-host-bridge", "__vec_from_extern_test", 6);
    if (fromExtern.binding.kind !== "support") throw new Error("invalid vec materializer fixture");
    const voidSignature = Object.freeze({ params: Object.freeze([]), results: Object.freeze([]) });
    const sourceCallable: PreparedComponentAbiEntry = {
      id: irUnitCallableBindingId(unit.id),
      structuralReferenceKey: irCallableBindingKey(irUnitFuncRef(fn).binding),
      slotPolicy: "required",
      intent: { kind: "callable", origin: "source", unitId: unit.id, signature: voidSignature },
    };
    const materializerEntry: PreparedComponentAbiEntry = {
      id: fromExtern.binding.bindingId,
      structuralReferenceKey: irCallableBindingKey(fromExtern.binding),
      slotPolicy: "required",
      intent: { kind: "callable", origin: "support", sourceId: unit.sourceId, signature: voidSignature },
    };
    const typeEntry = (ref: typeof carrier): PreparedComponentAbiEntry => ({
      id: ref.binding.bindingId,
      structuralReferenceKey: irTypeBindingKey(ref.binding),
      slotPolicy: "required",
      intent: { kind: "type", shapeKey: ref.name },
    });
    const abi = new Map(
      [sourceCallable, materializerEntry, typeEntry(carrier), typeEntry(data)].map(
        (entry) => [entry.id, entry] as const,
      ),
    );
    return { inventory, unit, fn, layout, fromExtern, abi };
  }

  it("rejects a mutable slot used on both sides of the suspension", () => {
    const { unit } = fixture();
    const extern = irVal({ kind: "externref" });
    const f64 = irVal({ kind: "f64" });
    const promise = asValueId(0);
    const written = asValueId(1);
    const resumed = asValueId(2);
    const returned = asValueId(3);
    const fn: IrFunction = {
      unitId: unit.id,
      name: "sharedSlot",
      params: [{ value: promise, type: extern, name: "p" }],
      resultTypes: [f64],
      blocks: [
        {
          id: asBlockId(0),
          blockArgs: [],
          blockArgTypes: [],
          instrs: [
            { kind: "const", value: { kind: "f64", value: 1 }, result: written, resultType: f64 },
            { kind: "slot.write", slotIndex: 0, value: written, result: null, resultType: null },
            { kind: "await", operand: promise, result: resumed, resultType: f64 },
            { kind: "slot.read", slotIndex: 0, result: returned, resultType: f64 },
          ],
          terminator: { kind: "return", values: [returned] },
        },
      ],
      exported: false,
      valueCount: 4,
      slots: [{ index: 0, name: "shared", type: f64 }],
      funcKind: "async",
    };
    expect(prepareSingleAwaitIrFunction(fn)).toBeNull();
  });
});
