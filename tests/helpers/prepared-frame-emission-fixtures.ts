// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { createHash } from "node:crypto";
import { createEmptyModule, type Import, type StructTypeDef, type WasmFunction } from "../../src/ir/types.js";
import type { IrBindingId, IrUnitId } from "../../src/ir/identity.js";
import { neutralToGc } from "../../src/wasm/physical/neutral-to-gc.js";
import { emitPreparedFrame } from "../../src/runtime/wasmgc/async/prepared-async-frame-engine.js";
import type {
  PreparedFrameHandle,
  PreparedFrameOutput,
  PreparedFramePlan,
  PreparedFrameResources,
  PreparedIrAsyncFrameResources,
} from "../../src/runtime/wasmgc/async/prepared-async-frame-types.js";
import {
  asAsyncStateId,
  canonicalPromiseAbi,
  createIrAsyncPlan,
  createPreparedIrAsyncRuntime,
  type IrAsyncPlan,
} from "../../src/ir/async-plan.js";
import type { CurrentPreparedIrAsyncRuntime } from "../../src/ir/runtime/contracts/prepared.js";
import { ASYNC_RUNTIME_FEATURES, asPreparedAsyncHostAdapter } from "../../src/ir/async-runtime-providers.js";
import { RuntimeManifestBuilder, projectRuntimeBackendRequirements } from "../../src/ir/runtime-manifest.js";
import { irCallableBindingKey, irImportFuncRef, irSupportFuncRef } from "../../src/ir/callable-bindings.js";
import { asValueId, irVal, type IrFunction } from "../../src/ir/nodes.js";
import { bumping, controlShape, counterShape, nativeGeneratorFrameKernel } from "./native-generator-frame-kernel.js";

const ext = { kind: "externref" } as const;
const num = { kind: "f64" } as const;
const i32 = { kind: "i32" } as const;

/** JS-host frame module; `make` builds a two-await plan over host Promise imports. */
export function hostPreparedFrameModule() {
  const mod = createEmptyModule();
  let sequence = 0;
  const handle = <T extends object>(target: T): PreparedFrameHandle<T> => ({
    bindingId: `test:${sequence++}` as IrBindingId,
    target,
  });
  const signature = (
    params: (typeof ext | typeof num | typeof i32 | { kind: "ref"; typeIdx: number })[],
    results: (typeof ext | typeof num | typeof i32)[],
  ) => {
    mod.types.push({ kind: "func", params, results });
    return mod.types.length - 1;
  };
  const imported = (
    name: string,
    params: Parameters<typeof signature>[0],
    results: Parameters<typeof signature>[1],
  ) => {
    const target: Import = { module: "host", name, desc: { kind: "func", typeIdx: signature(params, results) } };
    mod.imports.push(target);
    return handle(target);
  };
  const create = imported("create", [], [ext]);
  const resolve = imported("resolve", [ext], [ext]);
  const react = imported("react", [ext, ext, ext], [ext]);
  const wrap = imported("wrap", [i32, ext], [ext]);
  const fulfill = imported("fulfill", [ext, ext], [ext]);
  const reject = imported("reject", [ext, ext], [ext]);
  const caught = imported("caught", [], [ext]);
  const box = imported("box", [num], [ext]);
  const unbox = imported("unbox", [ext], [num]);
  const tag = { name: "exception", typeIdx: signature([ext], []) };
  mod.tags.push(tag);
  const allocate = (name: string, typeIdx: number) => {
    const fn: WasmFunction = { name, typeIdx, locals: [], body: [{ op: "unreachable" }], exported: false };
    mod.functions.push(fn);
    return handle(fn);
  };
  const make = (source: string, callbackBase: number, offset = 1) => {
    const owner = source as IrUnitId;
    const frame: StructTypeDef = {
      kind: "struct",
      name: `frame:${source}`,
      fields: [
        { name: "state", type: i32, mutable: true },
        { name: "sent", type: ext, mutable: true },
        { name: "mode", type: i32, mutable: true },
        { name: "abrupt", type: ext, mutable: true },
        { name: "error", type: ext, mutable: true },
        { name: "seed", type: num, mutable: false },
        { name: "live", type: num, mutable: true },
        { name: "first", type: num, mutable: true },
        { name: "result", type: ext, mutable: true },
      ],
    };
    mod.types.push(frame);
    const frameIndex = mod.types.length - 1;
    const entry = allocate("same", signature([num], [ext]));
    const resume = allocate("same_resume", signature([{ kind: "ref", typeIdx: frameIndex }], []));
    const stepType = signature([ext, ext], [ext]);
    const fulfillStep = allocate(`__cb_${callbackBase}`, stepType);
    const rejectStep = allocate(`__cb_${callbackBase + 1}`, stepType);
    const resources: PreparedFrameResources = {
      owner,
      frame: handle(frame),
      resultField: 8,
      entry,
      resume,
      fulfillStep,
      rejectStep,
      exceptionTag: handle(tag),
      runtime: {
        kind: "host",
        create,
        resolve,
        react,
        wrap,
        fulfill,
        reject,
        caught,
        fulfillCallback: { id: callbackBase, target: fulfillStep },
        rejectCallback: { id: callbackBase + 1, target: rejectStep },
      },
      operations: [box, unbox],
      conversions: [
        { from: num, to: ext, operation: { kind: "helper", target: box } },
        { from: ext, to: num, operation: { kind: "helper", target: unbox } },
      ],
      undefinedSource: { kind: "not-required" },
      assertCurrent() {},
      allocator: {
        function(h) {
          const imp = mod.imports.indexOf(h.target as Import);
          const def = mod.functions.indexOf(h.target as WasmFunction);
          if (imp < 0 && def < 0) throw new Error("unbound function");
          return { index: imp >= 0 ? imp : mod.imports.length + def, target: h.target };
        },
        type(h) {
          return { index: mod.types.indexOf(h.target), target: h.target };
        },
        tag(h) {
          return { index: mod.tags.indexOf(h.target as typeof tag), target: h.target };
        },
      },
    };
    const plan: PreparedFramePlan = {
      owner,
      handlers: [],
      kept: new Set(),
      values: [
        { id: 0, type: num, param: 0 },
        { id: 1, type: num, spill: 6 },
        { id: 2, type: num, spill: 7 },
        { id: 3, type: num },
      ],
      states: [
        {
          id: 0,
          restore: [],
          body(e) {
            e.body.push(
              { op: "local.get", index: e.local(0) },
              { op: "f64.const", value: offset },
              { op: "f64.add" },
              { op: "local.set", index: e.local(1) },
            );
          },
          terminator: {
            kind: "suspend",
            next: 1,
            live: [1],
            awaited(e) {
              e.body.push({ op: "local.get", index: e.local(0) }, e.call(box));
            },
          },
        },
        {
          id: 1,
          restore: [1],
          resume(e) {
            e.resumeValue();
            e.body.push(e.call(unbox), { op: "local.set", index: e.local(2) });
          },
          body() {},
          terminator: {
            kind: "suspend",
            next: 2,
            live: [1, 2],
            awaited(e) {
              e.body.push(
                { op: "local.get", index: e.local(2) },
                { op: "f64.const", value: 2 },
                { op: "f64.add" },
                e.call(box),
              );
            },
          },
        },
        {
          id: 2,
          restore: [1, 2],
          resume(e) {
            e.resumeValue();
            e.body.push(e.call(unbox), { op: "local.set", index: e.local(3) });
          },
          body() {},
          terminator: {
            kind: "resolve",
            value(e) {
              e.body.push(
                { op: "local.get", index: e.local(1) },
                { op: "local.get", index: e.local(2) },
                { op: "f64.add" },
                { op: "local.get", index: e.local(3) },
                { op: "f64.add" },
                e.call(box),
              );
            },
          },
        },
      ],
    };
    return { plan, resources };
  };
  const publish = (
    item: ReturnType<typeof make>,
    exportName: string,
    out: PreparedFrameOutput = emitPreparedFrame(item.plan, item.resources),
  ) => {
    for (const key of ["entry", "resume", "fulfillStep", "rejectStep"] as const)
      Object.assign(item.resources[key].target, { ...out[key], body: neutralToGc(out[key].body) });
    for (const [name, h] of [
      [exportName, item.resources.entry],
      [item.resources.fulfillStep.target.name, item.resources.fulfillStep],
      [item.resources.rejectStep.target.name, item.resources.rejectStep],
    ] as const) {
      mod.exports.push({ name, desc: { kind: "func", index: item.resources.allocator.function(h).index } });
    }
  };
  return { mod, make, publish, imported, signature, allocate };
}

/** Generator engine output for the synthetic kernel shapes. */
export const preparedGeneratorFrameFixtures: Readonly<Record<string, () => Uint8Array>> = {
  "generator-yield": () => nativeGeneratorFrameKernel(counterShape(bumping)),
  "generator-control": () => nativeGeneratorFrameKernel(controlShape),
};

type AdapterHost = Pick<ReturnType<typeof hostPreparedFrameModule>, "make" | "imported">;

/** The plan's runtime attachment on the host or the native standalone lane. */
export function adapterRuntime(plan: IrAsyncPlan, target: "host" | "standalone"): CurrentPreparedIrAsyncRuntime {
  const builder = new RuntimeManifestBuilder({
    target,
    backend: "wasmgc",
    numberBoundary: target === "host" ? { box: "host", unbox: "host" } : { box: "native", unbox: "native" },
  });
  for (const feature of plan.runtimeIntents) builder.requestFeature(feature);
  const manifest = builder.freeze();
  const providers = Object.freeze(manifest.providers.filter((p) => plan.runtimeIntents.some((f) => f === p.feature)));
  const capabilities = new Set(providers.flatMap((p) => p.hostCapabilities));
  const adapters = Object.freeze(
    manifest.hostCapabilityRecords
      .filter((r) => capabilities.has(r.capability))
      .map((r) => {
        const record = asPreparedAsyncHostAdapter(r);
        return Object.freeze({
          capability: record.capability,
          record,
          target: irImportFuncRef(record.module, record.field, record.field),
        });
      }),
  );
  return createPreparedIrAsyncRuntime({
    kind: target === "host" ? "host-wasmgc" : "standalone-native-wasmgc",
    plan,
    manifest,
    providers,
    backendRequirements: projectRuntimeBackendRequirements(providers),
    states: plan.states,
    adapters,
  });
}

/** The async function `same(seed: number)` that owns `plan`. */
function adapterFunction(plan: IrAsyncPlan, runtime: CurrentPreparedIrAsyncRuntime, valueCount: number): IrFunction {
  return {
    unitId: plan.ownerUnitId,
    name: "same",
    params: [{ value: asValueId(0), type: irVal(num), name: "seed" }],
    resultTypes: [irVal(ext)],
    blocks: [],
    exported: true,
    valueCount,
    funcKind: "async",
    asyncPlan: plan,
    asyncRuntime: runtime,
  };
}

/** A two-await IR plan through the adapter on the host harness; `mode` adds one call or constant form. */
export function adapterFixture(
  h: AdapterHost,
  suffix = "a",
  callbacks = 0,
  mode: "plain" | "converted" | "discard" | "undefined" | "f32" | "i64" = "plain",
) {
  const item = h.make(`ir-unit:v1:adapter:${suffix}`, callbacks);
  const owner = item.resources.owner;
  const increment = irSupportFuncRef(owner, "increment", "same");
  const sum = irSupportFuncRef(owner, "sum", "same");
  const callType = mode === "converted" ? ext : num;
  const incrementHandle = h.imported("increment", [callType], [callType]);
  const sumHandle = h.imported("sum", [callType, callType], [callType]);
  const constantType =
    mode === "undefined"
      ? ext
      : mode === "f32"
        ? ({ kind: "f32" } as const)
        : mode === "i64"
          ? ({ kind: "i64" } as const)
          : undefined;
  const undefinedHelper = mode === "undefined" ? h.imported("undefinedValue", [], [ext]) : undefined;
  const number = irVal(num);
  const value = asValueId;
  const plan = createIrAsyncPlan({
    schemaVersion: 1,
    ownerUnitId: owner,
    kind: "async-function",
    entry: asAsyncStateId(0),
    abi: canonicalPromiseAbi(mode === "undefined" ? irVal(ext) : number),
    params: [{ value: value(0), type: number }],
    values: [
      ...[0, 1, 2, 3, 4, 5].map((id) => ({ value: value(id), type: number })),
      ...(constantType ? [{ value: value(6), type: irVal(constantType) }] : []),
    ],
    spills: [1, 2].map((id) => ({ value: value(id), type: number, storage: "ssa" as const })),
    handlers: [],
    runtimeIntents: [
      ...ASYNC_RUNTIME_FEATURES,
      "promise.number.bridge",
      ...(mode === "undefined" ? ["value.undefined" as const] : []),
    ],
    states: [
      {
        id: asAsyncStateId(0),
        body: [{ kind: "call", target: increment, args: [value(0)], result: value(1), resultType: number }],
        terminator: {
          kind: "suspend",
          awaited: value(0),
          resume: { state: asAsyncStateId(1), value: value(2) },
          rejected: { kind: "reject" },
          live: [value(1)],
        },
      },
      {
        id: asAsyncStateId(1),
        resume: { value: value(2), type: number, source: "fulfilled" },
        body: [],
        terminator: {
          kind: "suspend",
          awaited: value(2),
          resume: { state: asAsyncStateId(2), value: value(3) },
          rejected: { kind: "reject" },
          live: [value(1), value(2)],
        },
      },
      {
        id: asAsyncStateId(2),
        resume: { value: value(3), type: number, source: "fulfilled" },
        body: [
          { kind: "call", target: sum, args: [value(1), value(2)], result: value(4), resultType: number },
          { kind: "call", target: sum, args: [value(4), value(3)], result: value(5), resultType: number },
          ...(mode === "discard"
            ? [{ kind: "call" as const, target: increment, args: [value(3)], result: null, resultType: null }]
            : []),
          ...(constantType
            ? [
                {
                  kind: "const" as const,
                  result: value(6),
                  resultType: irVal(constantType),
                  value:
                    mode === "undefined"
                      ? { kind: "undefined" as const }
                      : mode === "f32"
                        ? { kind: "f32" as const, value: 3.5 }
                        : { kind: "i64" as const, value: 7n },
                },
              ]
            : []),
        ],
        terminator: { kind: "resolve", value: value(mode === "undefined" ? 6 : 5) },
      },
    ],
  });
  const runtime = adapterRuntime(plan, "host");
  const fn = adapterFunction(plan, runtime, 6);
  const resources: PreparedIrAsyncFrameResources = {
    ...item.resources,
    values: [
      ...item.plan.values,
      { id: 4, type: num },
      { id: 5, type: num },
      ...(constantType ? [{ id: 6, type: constantType }] : []),
    ],
    operations: [
      ...item.resources.operations,
      incrementHandle,
      sumHandle,
      ...(undefinedHelper ? [undefinedHelper] : []),
    ],
    undefinedSource: undefinedHelper ? { kind: "helper", target: undefinedHelper } : item.resources.undefinedSource,
    callTargets: new Map([
      [irCallableBindingKey(increment.binding), incrementHandle],
      [irCallableBindingKey(sum.binding), sumHandle],
    ]),
    callSignatures: new Map([
      [irCallableBindingKey(increment.binding), { params: [callType], results: [callType] }],
      [irCallableBindingKey(sum.binding), { params: [callType, callType], results: [callType] }],
    ]),
  };
  return { item, fn, runtime, resources };
}

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
