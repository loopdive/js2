// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { createHash } from "node:crypto";
import { emitBinary } from "../../src/emit/binary.js";
import { prepareWholeIrProgram } from "../../src/ir/prepared-program/program-preparation.js";
import { acceptPreparedIrProgram, emitAcceptedIrProgram } from "../../src/ir/prepared-program/program-consumer.js";
import type { PreparedIrProgram } from "../../src/ir/prepared-program/program.js";
import { createEmptyModule, type Import, type StructTypeDef, type WasmFunction } from "../../src/ir/types.js";
import type { IrBindingId, IrUnitId } from "../../src/ir/identity.js";
import type { Instr, ValType } from "../../src/wasm/model/instructions.js";
import { neutralToGc } from "../../src/wasm/physical/neutral-to-gc.js";
import { emitPreparedFrame } from "../../src/runtime/wasmgc/async/prepared-async-frame-engine.js";
import type {
  PreparedFrameFunction,
  PreparedFrameHandle,
  PreparedFrameOperation,
  PreparedFrameOutput,
  PreparedFramePlan,
  PreparedFrameResources,
  PreparedIrAsyncFrameResources,
} from "../../src/runtime/wasmgc/async/prepared-async-frame-types.js";
import { emitPreparedIrAsyncFrame } from "../../src/backend/wasmgc/async/prepared-async-frame-adapter.js";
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
import { asValueId, irVal, type IrFunction, type IrInstr, type IrType } from "../../src/ir/nodes.js";
import { nativePreparedFrameKernel, type SyntheticFrameLayout } from "./native-prepared-frame-kernel.js";
import { bumping, controlShape, counterShape, nativeGeneratorFrameKernel } from "./native-generator-frame-kernel.js";
import { replayOptions } from "./ir-whole-program-replay.js";
import { requireProgram, sourceInput } from "./typed-program-fixtures.js";
import { gcModule } from "./gc-module.js";

const ext = { kind: "externref" } as const;
const num = { kind: "f64" } as const;
const i32 = { kind: "i32" } as const;
const get = (index: number): Instr => ({ op: "local.get", index });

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

/** One plan with every terminator kind: goto, branch, suspend, then resolve. */
function controlStates(condition: PreparedFrameOperation, value: PreparedFrameOperation): PreparedFramePlan["states"] {
  return [
    { id: 0, restore: [], body() {}, terminator: { kind: "goto", target: 1 } },
    { id: 1, restore: [], body() {}, terminator: { kind: "branch", condition, whenTrue: 2, whenFalse: 3 } },
    { id: 2, restore: [], body() {}, terminator: { kind: "suspend", awaited: value, next: 3, live: [] } },
    { id: 3, restore: [], body() {}, terminator: { kind: "resolve", value } },
  ];
}

function hostFixture(control: boolean): Uint8Array {
  const host = hostPreparedFrameModule();
  const item = host.make("fixture:host", 0);
  const plan: PreparedFramePlan = control
    ? {
        ...item.plan,
        states: controlStates(
          (e) => e.body.push(get(e.local(0)), { op: "f64.const", value: 0 }, { op: "f64.gt" }),
          (e) => {
            e.body.push(get(e.local(0)));
            e.convert(num, ext);
          },
        ),
      }
    : item.plan;
  host.publish({ ...item, plan }, "run");
  return emitBinary(host.mod);
}

function nativeFixture(shape: "await" | "return" | "control" | "mark-handled"): Uint8Array {
  const kernel = nativePreparedFrameKernel(
    undefined,
    undefined,
    shape === "return" ? "return" : "await",
    shape === "mark-handled",
  );
  kernel.publish(
    shape === "control"
      ? {
          ...kernel.plan,
          states: controlStates(
            (e) => e.body.push(get(e.local(0)), { op: "ref.is_null" }),
            (e) => e.body.push(get(e.local(0))),
          ),
        }
      : undefined,
  );
  return emitBinary(kernel.module);
}

/** Engine-output fixtures covering every terminator kind, host and native, as published modules. */
export const preparedFrameEmissionFixtures: Readonly<Record<string, () => Uint8Array>> = {
  "host-await": () => hostFixture(false),
  "host-control": () => hostFixture(true),
  "native-await": () => nativeFixture("await"),
  "native-return": () => nativeFixture("return"),
  "native-control": () => nativeFixture("control"),
  "native-mark-handled": () => nativeFixture("mark-handled"),
};

const frameSources = {
  two: "export async function run(seed:number):Promise<number>{const first=await seed; const second=await first; return second;}",
  live: "export async function run(seed:number, other:number):Promise<number>{const first=await seed; await other; return first;}",
  void: "export async function run(seed:number):Promise<void>{await seed; return;}",
  call: "function twice(x:number):number{return x*2;} export async function run(seed:number):Promise<number>{const a=await seed; return twice(a);}",
} as const;

/** Prepares with IR GVN off, as the #3527 frame tests do. */
function prepareFrameSource(source: string, target: "standalone" | "host"): PreparedIrProgram {
  const saved = process.env.JS2WASM_IR_GVN;
  process.env.JS2WASM_IR_GVN = "0";
  try {
    const policy =
      target === "host"
        ? ({ backend: "wasmgc", target: "host" } as const)
        : ({
            backend: "wasmgc",
            target: "standalone",
            stringConst: { storage: "native" },
            stringConcat: { concat: "native" },
            numberBoundary: { box: "native", unbox: "native" },
          } as const);
    return requireProgram(prepareWholeIrProgram({ ...sourceInput({ "./entry.ts": source }), policy }));
  } finally {
    if (saved === undefined) Reflect.deleteProperty(process.env, "JS2WASM_IR_GVN");
    else process.env.JS2WASM_IR_GVN = saved;
  }
}

function nativeSourceFixture(source: keyof typeof frameSources): Uint8Array {
  const program = prepareFrameSource(frameSources[source], "standalone");
  const kernel = nativePreparedFrameKernel(undefined, {
    fn: program.runtime[0]!.prepared.functions.find((f) => f.name === "run")!,
    backend: "wasmgc",
    target: "standalone",
    abiEntries: program.abi.entries,
    anchor: program.inventory.sources.find((s) => s.kind === "entry")!,
    declarationOrderStart: Math.max(...program.abi.entries.map((row) => row.plan.order.declarationOrder)) + 1,
  });
  kernel.publish();
  return emitBinary(kernel.module);
}

function hostSourceFixture(source: keyof typeof frameSources): Uint8Array {
  const acceptance = acceptPreparedIrProgram(prepareFrameSource(frameSources[source], "host"), replayOptions("wasmgc"));
  if (acceptance.kind !== "accepted") throw new Error(`host frame source not accepted: ${acceptance.kind}`);
  return emitBinary(gcModule(emitAcceptedIrProgram(acceptance).module));
}

/** Frame modules from real source programs, through the native kernel and the host consumer. */
export const preparedFrameSourceFixtures: Readonly<Record<string, () => Uint8Array>> = {
  "native-source-two": () => nativeSourceFixture("two"),
  "native-source-live": () => nativeSourceFixture("live"),
  "native-source-void": () => nativeSourceFixture("void"),
  "host-source-two": () => hostSourceFixture("two"),
  "host-source-call": () => hostSourceFixture("call"),
  "host-source-void": () => hostSourceFixture("void"),
};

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

/** The control plan's callees, with bodies for the native kernel; the host imports them. */
const controlCallees = {
  start: { params: [num], results: [num], body: [get(0)] },
  less: { params: [num, num], results: [i32], body: [get(0), get(1), { op: "f64.lt" }] },
  wrap: { params: [num], results: [ext], body: [{ op: "ref.null.extern" }] },
  sum: { params: [num, ext], results: [num], body: [get(0)] },
  tick: { params: [], results: [], body: [] },
  undefinedValue: { params: [], results: [ext], body: [{ op: "ref.null.extern" }] },
} satisfies SyntheticFrameLayout["callees"];
type ControlCallee = Exclude<keyof typeof controlCallees, "undefinedValue">;
const CONTROL_CALLS: readonly ControlCallee[] = ["start", "less", "wrap", "sum", "tick"];

/** Value `id` has type `CONTROL_TYPES[id]`: the parameter, the two loop spills, then one value per definition. */
const CONTROL_TYPES: readonly ValType[] = [num, num, num, { kind: "f32" }, { kind: "i64" }, i32, i32, ext, ext, i32];
const CONTROL_VALUES = [...CONTROL_TYPES, ext, ext, num, num];

/**
 * The five-state loop of `async-prepare-ir.ts` with scalar parameters: a `goto`, a `branch` on an i32, an `await`, a
 * loop-carried `updates` row and an undefined `resolve`. State 0 also reaches every constant arm and every call arm
 * of the adapter's instruction lowering, each with its own result value. Nothing converts, so the host and the native
 * runtime lower the same plan.
 */
function controlAdapterPlan(owner: IrUnitId): IrAsyncPlan {
  const value = asValueId;
  const state = asAsyncStateId;
  const type = (id: number) => irVal(CONTROL_VALUES[id]!);
  const call = (name: ControlCallee, args: readonly number[], result?: number): IrInstr => ({
    kind: "call",
    target: irSupportFuncRef(owner, name, name),
    args: args.map(value),
    result: result === undefined ? null : value(result),
    resultType: result === undefined ? null : type(result),
  });
  const constant = (id: number, literal: Extract<IrInstr, { kind: "const" }>["value"]): IrInstr => ({
    kind: "const",
    result: value(id),
    resultType: type(id),
    value: literal,
  });
  return createIrAsyncPlan({
    schemaVersion: 1,
    ownerUnitId: owner,
    kind: "async-function",
    entry: state(0),
    abi: canonicalPromiseAbi(null),
    params: [{ value: value(0), type: type(0) }],
    values: CONTROL_VALUES.map((_, id) => ({ value: value(id), type: type(id) })),
    spills: [1, 2].map((id) => ({ value: value(id), type: type(id), storage: "slot" as const })),
    handlers: [],
    runtimeIntents: [...ASYNC_RUNTIME_FEATURES, "value.undefined"],
    states: [
      {
        id: state(0),
        body: [
          constant(1, { kind: "f64", value: 0.5 }),
          call("start", [0], 2),
          constant(3, { kind: "f32", value: 2.5 }),
          constant(4, { kind: "i64", value: 7n }),
          constant(5, { kind: "i32", value: 3 }),
          constant(6, { kind: "bool", value: true }),
          constant(7, { kind: "null" }),
          constant(8, { kind: "undefined" }),
          call("start", [0]),
          call("tick", []),
        ],
        terminator: { kind: "goto", target: state(1) },
      },
      {
        id: state(1),
        body: [call("less", [2, 1], 9)],
        terminator: { kind: "branch", condition: value(9), ifTrue: state(2), ifFalse: state(4) },
      },
      {
        id: state(2),
        body: [call("wrap", [2], 10)],
        terminator: {
          kind: "suspend",
          awaited: value(10),
          resume: { state: state(3), value: value(11) },
          rejected: { kind: "reject" },
          live: [value(1), value(2)],
        },
      },
      {
        id: state(3),
        resume: { value: value(11), type: type(11), source: "fulfilled" },
        body: [call("sum", [1, 11], 12), call("start", [2], 13)],
        updates: [
          { target: value(1), value: value(12) },
          { target: value(2), value: value(13) },
        ],
        terminator: { kind: "goto", target: state(1) },
      },
      { id: state(4), body: [], terminator: { kind: "resolve" } },
    ],
  });
}

/** The control plan's IR mapping over a frame whose fields 5, 6 and 7 hold the parameter and the two spills. */
function controlOutput<R extends PreparedFrameResources>(
  owner: IrUnitId,
  resources: R,
  callee: (name: keyof typeof controlCallees) => PreparedFrameFunction,
) {
  const plan = controlAdapterPlan(owner);
  const runtime = adapterRuntime(plan, resources.runtime.kind === "host" ? "host" : "standalone");
  const key = (name: ControlCallee) => irCallableBindingKey(irSupportFuncRef(owner, name, name).binding);
  const undefinedValue = callee("undefinedValue");
  const mapped: PreparedIrAsyncFrameResources = {
    ...resources,
    owner,
    values: CONTROL_VALUES.map((type, id) => ({
      id,
      type,
      ...(id === 0 ? { param: 0 } : id < 3 ? { spill: id + 5 } : {}),
    })),
    operations: [...resources.operations, ...CONTROL_CALLS.map(callee), undefinedValue],
    undefinedSource: { kind: "helper", target: undefinedValue },
    callTargets: new Map(CONTROL_CALLS.map((name) => [key(name), callee(name)])),
    callSignatures: new Map(
      CONTROL_CALLS.map((name) => [
        key(name),
        { params: controlCallees[name].params, results: controlCallees[name].results },
      ]),
    ),
  };
  return emitPreparedIrAsyncFrame(adapterFunction(plan, runtime, CONTROL_VALUES.length), runtime, mapped);
}

function hostAdapterControl(): Uint8Array {
  const host = hostPreparedFrameModule();
  const item = host.make("ir-unit:v1:adapter:control", 0);
  const imported = new Map(
    Object.entries(controlCallees).map(([name, row]) => [name, host.imported(name, row.params, row.results)]),
  );
  host.publish(
    item,
    "run",
    controlOutput(item.resources.owner, item.resources, (name) => imported.get(name)!),
  );
  return emitBinary(host.mod);
}

function nativeAdapterControl(): Uint8Array {
  const kernel = nativePreparedFrameKernel(undefined, undefined, "await", false, {
    params: [num],
    fields: [
      { name: "seed", type: num, mutable: false },
      { name: "total", type: num, mutable: true },
      { name: "i", type: num, mutable: true },
    ],
    callees: controlCallees,
  });
  const owner = "ir-unit:v1:adapter:control" as IrUnitId;
  kernel.publish(
    undefined,
    controlOutput(owner, kernel.resources, (name) => kernel.callees[name]!),
  );
  return emitBinary(kernel.module);
}

/** The IR adapter's output for the control plan, host and native: its instruction, value and state mapping. */
export const preparedFrameAdapterFixtures: Readonly<Record<string, () => Uint8Array>> = {
  "adapter-host-control": hostAdapterControl,
  "adapter-native-control": nativeAdapterControl,
};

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
