// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { createEmptyModule } from "../../src/ir/types.js";
import type { IrUnitId } from "../../src/ir/identity.js";
import type { Instr, ValType } from "../../src/wasm/model/instructions.js";
import { PhysicalModuleReservations } from "../../src/wasm/physical/module-reservations.js";
import { emitBinary } from "../../src/emit/binary.js";
import { emitPreparedGeneratorFrame } from "../../src/runtime/wasmgc/frame/prepared-generator-frame-engine.js";
import type {
  PreparedFrameEmission,
  PreparedFrameFunction,
  PreparedFrameOperation,
  PreparedFramePlan,
  PreparedFrameYield,
} from "../../src/runtime/wasmgc/async/prepared-async-frame-types.js";
import { fillKernelTypeError, kernelText, kernelTypeErrorFields } from "./kernel-type-error.js";
import { preparedFrameAllocator } from "./prepared-frame-allocator.js";

const ext = { kind: "externref" } as const;
const i32 = { kind: "i32" } as const;
const get = (index: number): Instr => ({ op: "local.get", index });

/** Test-only state operations. `reenter` and `observe` take the running frame (resume local 0). */
export interface GeneratorKernelOperations {
  /** `() → ()`: counts body work, read back through the `count` export. */
  readonly bump: PreparedFrameFunction;
  /** `(externref) → ()`: throws its argument on the frame tag. */
  readonly boom: PreparedFrameFunction;
  /** `(ref $frame) → ()`: resumes the frame that is running. */
  readonly reenter: PreparedFrameFunction;
  /** `(ref $frame) → ()`: records frame field 0, read back through the `observed` export. */
  readonly observe: PreparedFrameFunction;
}

type Plan = PreparedFramePlan<PreparedFrameYield>;
/** A synthetic generator plan without its owner; the states may call the kernel's operations. */
export interface GeneratorShape {
  readonly values: Plan["values"];
  states(ops: GeneratorKernelOperations): Plan["states"];
}

export const read = (id: number) => (e: PreparedFrameEmission) => e.body.push(get(e.local(id)));
const resumeInto = (id: number) => (e: PreparedFrameEmission) => {
  e.resumeValue();
  e.body.push({ op: "local.set", index: e.local(id) });
};

export const bumping = (ops: GeneratorKernelOperations) => (e: PreparedFrameEmission) => e.body.push(e.call(ops.bump));

/**
 * `function* (x) { body(); yield x; bump(); return yield sent; }`. States: start, yield x, yield the sent value,
 * return the sent value.
 */
export function counterShape(body: (ops: GeneratorKernelOperations) => PreparedFrameOperation): GeneratorShape {
  return {
    values: [
      { id: 0, type: ext, param: 0 },
      { id: 1, type: ext },
      { id: 2, type: ext },
      { id: 3, type: ext },
    ],
    states: (ops) => [
      { id: 0, restore: [], body() {}, terminator: { kind: "suspend", next: 1, live: [] } },
      {
        id: 1,
        restore: [],
        resume: resumeInto(1),
        body: body(ops),
        terminator: { kind: "suspend", next: 2, live: [], yielded: read(0) },
      },
      {
        id: 2,
        restore: [],
        resume: resumeInto(2),
        body: bumping(ops),
        terminator: { kind: "suspend", next: 3, live: [], yielded: read(2) },
      },
      { id: 3, restore: [], resume: resumeInto(3), body() {}, terminator: { kind: "resolve", value: read(3) } },
    ],
  };
}

/**
 * `function* (flag: i32) { const s = yield; if (flag) { observe(); yield s; } else yield; return s; }`: a `branch`
 * and a `goto` between the start and the two yields, with `s` spilled across them.
 */
export const controlShape: GeneratorShape = {
  values: [
    { id: 0, type: i32, param: 0 },
    { id: 1, type: ext, spill: 6 },
    { id: 2, type: ext },
  ],
  states: (ops) => [
    { id: 0, restore: [], body() {}, terminator: { kind: "suspend", next: 1, live: [] } },
    {
      id: 1,
      restore: [],
      resume: resumeInto(1),
      body() {},
      terminator: { kind: "branch", condition: read(0), whenTrue: 2, whenFalse: 3 },
    },
    {
      id: 2,
      restore: [],
      body: (e) => e.body.push(get(0), e.call(ops.observe)),
      terminator: { kind: "goto", target: 4 },
    },
    {
      id: 3,
      restore: [],
      body() {},
      terminator: { kind: "suspend", next: 5, live: [1], yielded: (e) => e.undefinedValue() },
    },
    { id: 4, restore: [], body() {}, terminator: { kind: "suspend", next: 5, live: [1], yielded: read(1) } },
    { id: 5, restore: [1], resume: resumeInto(2), body() {}, terminator: { kind: "resolve", value: read(1) } },
  ],
};

/**
 * Runtime-kernel harness for a synthetic generator frame plan: the production generator engine and error
 * constructor, with zero imports. `step(generator, mode, sent)` drives the resume from JS.
 */
export function nativeGeneratorFrameKernel({ values, states }: GeneratorShape): Uint8Array {
  const module = createEmptyModule(),
    tx = new PhysicalModuleReservations(module);
  const fields = values
    .filter((v) => v.param !== undefined || v.spill !== undefined)
    .map((v) => ({
      index: v.param === undefined ? v.spill! : 5 + v.param,
      type: v.type,
      mutable: v.param === undefined,
    }))
    .sort((a, b) => a.index - b.index);
  const frame = tx.reserveType("frame", {
    kind: "struct",
    name: "frame",
    fields: [
      ...["state", "sent", "mode", "abrupt", "error"].map((name, index) => ({
        name,
        type: index === 0 || index === 2 ? i32 : ext,
        mutable: true,
      })),
      ...fields.map((field) => ({ name: `field${field.index}`, type: field.type, mutable: field.mutable })),
    ],
  });
  const error = tx.reserveType("error", { kind: "struct", name: "TypeError", fields: kernelTypeErrorFields });
  const unit = tx.reserveType("unit", { kind: "struct", name: "unit", fields: [] });
  const stringArray = tx.reserveType("string", { kind: "array", name: "kernelString", element: i32, mutable: false });
  const frameRef: ValType = { kind: "ref", typeIdx: frame.typeIndex };
  const tag = tx.reserveTag("exception", { params: [ext], results: [] }, { kind: "defined", name: "exception" });
  if (tag.kind !== "tag") throw Error("kernel requires a defined tag");
  const fn = (name: string, params: readonly ValType[], results: readonly ValType[]) =>
    tx.reserveFunction(name, name, { params, results });
  const params = values.filter((v) => v.param !== undefined).sort((a, b) => a.param! - b.param!);
  const entry = fn(
    "run",
    params.map((v) => v.type),
    [ext],
  );
  const resume = fn("resume", [frameRef, i32, ext], [ext, i32]);
  const construct = fn("newTypeError", [ext], [ext]);
  const isTypeError = fn("isTypeError", [ext], [i32]);
  const undefinedValue = fn("undefined", [], [ext]);
  const bump = fn("bump", [], []);
  const boom = fn("boom", [ext], []);
  const reenter = fn("reenter", [frameRef], []);
  const observe = fn("observe", [frameRef], []);
  const step = fn("step", [ext, i32, ext], [ext, i32]);
  const count = fn("count", [], [i32]);
  const observed = fn("observed", [], [i32]);
  const globals = {
    errorName: tx.reserveGlobal("global:error-name", "errorName", ext, false),
    message: tx.reserveGlobal("global:message", "message", ext, false),
    undefined: tx.reserveGlobal("global:undefined", "undefined", ext, false),
    count: tx.reserveGlobal("global:count", "count", i32, true),
    observed: tx.reserveGlobal("global:observed", "observed", i32, true),
  };
  tx.freezeReservations();
  const { handle, struct, allocator, assertCurrent } = preparedFrameAllocator(tx);
  const owner = "native-generator-kernel" as IrUnitId;
  const undefinedHandle = handle(undefinedValue);
  const ops: GeneratorKernelOperations = {
    bump: handle(bump),
    boom: handle(boom),
    reenter: handle(reenter),
    observe: handle(observe),
  };
  const out = emitPreparedGeneratorFrame(
    { owner, handlers: [], values, states: states(ops) },
    {
      owner,
      allocator,
      frame: struct(frame),
      entry: handle(entry),
      resume: handle(resume),
      exceptionTag: handle(tag),
      operations: [undefinedHandle, ...Object.values(ops)],
      conversions: [],
      undefinedSource: { kind: "helper", target: undefinedHandle },
      typeError: {
        construct: handle(construct),
        message: [{ op: "global.get", index: tx.physicalIndex(globals.message) }],
      },
      assertCurrent,
    },
  );
  tx.fillFunction(entry, out.entry);
  tx.fillFunction(resume, out.resume);
  fillKernelTypeError(tx, { error, errorName: globals.errorName, construct, isTypeError });
  const global = (token: (typeof globals)[keyof typeof globals]) => tx.physicalIndex(token);
  tx.fillGlobal(globals.errorName, kernelText(stringArray, "TypeError"));
  tx.fillGlobal(globals.message, kernelText(stringArray, "Generator is already running"));
  tx.fillGlobal(globals.undefined, [{ op: "struct.new", typeIdx: unit.typeIndex }, { op: "extern.convert_any" }]);
  tx.fillGlobal(globals.count, [{ op: "i32.const", value: 0 }]);
  tx.fillGlobal(globals.observed, [{ op: "i32.const", value: 0 }]);
  const bodies: [typeof entry, Instr[]][] = [
    [undefinedValue, [{ op: "global.get", index: global(globals.undefined) }]],
    [
      bump,
      [
        { op: "global.get", index: global(globals.count) },
        { op: "i32.const", value: 1 },
        { op: "i32.add" },
        { op: "global.set", index: global(globals.count) },
      ],
    ],
    [boom, [get(0), { op: "throw", tagIdx: tx.physicalIndex(tag) }]],
    [
      reenter,
      [
        get(0),
        { op: "i32.const", value: 0 },
        { op: "ref.null.extern" },
        { op: "call", funcIdx: resume.handle },
        { op: "drop" },
        { op: "drop" },
      ],
    ],
    [
      observe,
      [
        get(0),
        { op: "struct.get", typeIdx: frame.typeIndex, fieldIdx: 0 },
        { op: "global.set", index: global(globals.observed) },
      ],
    ],
    [
      step,
      [
        get(0),
        { op: "any.convert_extern" },
        { op: "ref.cast", typeIdx: frame.typeIndex },
        get(1),
        get(2),
        { op: "call", funcIdx: resume.handle },
      ],
    ],
    [count, [{ op: "global.get", index: global(globals.count) }]],
    [observed, [{ op: "global.get", index: global(globals.observed) }]],
  ];
  for (const [token, body] of bodies) tx.fillFunction(token, { locals: [], body });
  for (const [name, token] of Object.entries({
    run: entry,
    step,
    count,
    observed,
    isTypeError,
    undefined: undefinedValue,
  }))
    tx.defineExport("export:" + name, name, token);
  tx.defineExport("export:tag", "tag", tag);
  tx.seal();
  return emitBinary(module);
}
