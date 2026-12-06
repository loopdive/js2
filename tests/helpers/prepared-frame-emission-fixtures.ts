// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { createHash } from "node:crypto";
import { emitBinary } from "../../src/emit/binary.js";
import { prepareWholeIrProgram } from "../../src/ir/program-preparation.js";
import { acceptPreparedIrProgram, emitAcceptedIrProgram } from "../../src/ir/program-consumer.js";
import type { PreparedIrProgram } from "../../src/ir/program.js";
import { createEmptyModule, type Import, type StructTypeDef, type WasmFunction } from "../../src/ir/types.js";
import type { IrBindingId, IrUnitId } from "../../src/ir/identity.js";
import type { Instr } from "../../src/wasm/model/instructions.js";
import { emitPreparedFrame } from "../../src/runtime/wasmgc/async/prepared-async-frame-engine.js";
import type {
  PreparedFrameHandle,
  PreparedFrameOperation,
  PreparedFrameOutput,
  PreparedFramePlan,
  PreparedFrameResources,
} from "../../src/runtime/wasmgc/async/prepared-async-frame-types.js";
import { nativePreparedFrameKernel } from "./native-prepared-frame-kernel.js";
import { bumping, controlShape, counterShape, nativeGeneratorFrameKernel } from "./native-generator-frame-kernel.js";
import { replayOptions } from "./ir-whole-program-replay.js";
import { requireProgram, sourceInput } from "./typed-program-fixtures.js";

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
    results: (typeof ext | typeof num)[],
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
      Object.assign(item.resources[key].target, out[key]);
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
  return emitBinary(emitAcceptedIrProgram(acceptance).module);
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

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
