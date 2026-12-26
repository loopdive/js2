// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrUnitId } from "../../src/ir/identity.js";
import type { Instr, ValType } from "../../src/wasm/model/instructions.js";
import { emitBinary } from "../../src/emit/binary.js";
import { emitPreparedGeneratorFrame } from "../../src/runtime/wasmgc/frame/prepared-generator-frame-engine.js";
import type {
  PreparedFrameEmission,
  PreparedFrameFunction,
  PreparedFrameOperation,
  PreparedFramePlan,
  PreparedFrameYield,
} from "../../src/runtime/wasmgc/async/prepared-async-frame-types.js";
import {
  reservePreparedNativeGeneratorFrame,
  fillPreparedNativeGeneratorFrame,
} from "../../src/backend/wasmgc/resources/prepared-native-generator-frame.js";
import { planPreparedNativeGeneratorFrame } from "../../src/ir/program/prepared-native-generator-frame-plan.js";
import type { PreparedNativeFrameInput } from "../../src/ir/program/prepared-async-frame-contracts.js";
import {
  buildBoxNumberBody,
  buildBoxNumberLocals,
  buildTypeofNumberBody,
  buildUnboxNumberBody,
  buildUnboxNumberLocals,
} from "../../src/runtime/wasmgc/values/number-bodies.js";
import { buildBoxBooleanType, buildBoxNumberType } from "../../src/runtime/wasmgc/values/primitive-layouts.js";
import { fillKernelTypeError, kernelText, kernelTypeErrorFields } from "./kernel-type-error.js";
import { ext, frameFixedFields, frameKernelLedger, get, i32, preparedFrameAllocator } from "./frame-kernel-ledger.js";

/** Test-only state operations. `reenter` and `observe` take the running frame (resume local 0). */
export interface GeneratorKernelOperations {
  /** `() → ()`: counts body work, read back through the `count` export. */
  readonly bump: PreparedFrameFunction;
  /** `(externref) → ()`: throws its argument on the frame tag. */
  readonly boom: PreparedFrameFunction;
  /** `(ref $frame, i32 mode) → ()`: resumes the frame that is running, in that mode. */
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

/**
 * The start suspend. It hands out the generator's function object (#8038), which `undefined` stands in for: the
 * kernel's creation answers the frame and ignores it.
 */
export const START = { kind: "suspend", next: 1, live: [], yielded: (e: PreparedFrameEmission) => e.undefinedValue() };

export const bumping = (ops: GeneratorKernelOperations) => (e: PreparedFrameEmission) => e.body.push(e.call(ops.bump));

const any = { kind: "anyref" } as const;

/** `step(generator, mode, sent) → (value, done)`: casts the generator to its frame and resumes it. */
const stepBody = (frameType: number, resume: number): Instr[] => [
  get(0),
  { op: "any.convert_extern" },
  { op: "ref.cast", typeIdx: frameType },
  get(1),
  get(2),
  { op: "call", funcIdx: resume },
];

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
      { id: 0, restore: [], body() {}, terminator: START },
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
    { id: 0, restore: [], body() {}, terminator: START },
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
  const { module, tx, fn } = frameKernelLedger();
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
      ...frameFixedFields(),
      ...fields.map((field) => ({ name: `field${field.index}`, type: field.type, mutable: field.mutable })),
    ],
  });
  const error = tx.reserveType("error", { kind: "struct", name: "TypeError", fields: kernelTypeErrorFields });
  const unit = tx.reserveType("unit", { kind: "struct", name: "unit", fields: [] });
  const stringArray = tx.reserveType("string", { kind: "array", name: "kernelString", element: i32, mutable: false });
  const frameRef: ValType = { kind: "ref", typeIdx: frame.typeIndex };
  const tag = tx.reserveTag("exception", { params: [ext], results: [] }, { kind: "defined", name: "exception" });
  if (tag.kind !== "tag") throw Error("kernel requires a defined tag");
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
  const reenter = fn("reenter", [frameRef, i32], []);
  const observe = fn("observe", [frameRef], []);
  const step = fn("step", [ext, i32, ext], [ext, i32]);
  const frameStep = fn("frameStep", [any, i32, ext], [ext, i32]);
  const stepTypeIdx = tx.internFunctionType([any, i32, ext], [ext, i32], "$GeneratorStep");
  const createGenerator = fn("createGenerator", [ext, any, { kind: "ref_null", typeIdx: stepTypeIdx }], [ext]);
  const count = fn("count", [], [i32]);
  const observed = fn("observed", [], [i32]);
  const messageLength = fn("messageLength", [ext], [i32]);
  const messageChar = fn("messageChar", [ext, i32], [i32]);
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
    { owner, handlers: [], kept: new Set(), values, states: states(ops) },
    {
      owner,
      allocator,
      frame: struct(frame),
      entry: handle(entry),
      resume: handle(resume),
      step: handle(frameStep),
      createGenerator: handle(createGenerator),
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
  tx.fillFunction(frameStep, out.step);
  tx.declareFunctionReference(frameStep);
  fillKernelTypeError(tx, { error, errorName: globals.errorName, construct, isTypeError });
  const global = (token: (typeof globals)[keyof typeof globals]) => tx.physicalIndex(token);
  tx.fillGlobal(globals.errorName, kernelText(stringArray, "TypeError"));
  tx.fillGlobal(globals.message, kernelText(stringArray, "Generator is already running"));
  tx.fillGlobal(globals.undefined, [{ op: "struct.new", typeIdx: unit.typeIndex }, { op: "extern.convert_any" }]);
  tx.fillGlobal(globals.count, [{ op: "i32.const", value: 0 }]);
  tx.fillGlobal(globals.observed, [{ op: "i32.const", value: 0 }]);
  const message: Instr[] = [
    get(0),
    { op: "any.convert_extern" },
    { op: "ref.cast", typeIdx: error.typeIndex },
    { op: "struct.get", typeIdx: error.typeIndex, fieldIdx: 1 },
    { op: "any.convert_extern" },
    { op: "ref.cast", typeIdx: stringArray.typeIndex },
  ];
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
        get(1),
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
    [step, stepBody(frame.typeIndex, resume.handle)],
    // Creation answers the frame, which `step` resumes: the realm's generator object is out of kernel scope.
    [createGenerator, [get(1), { op: "extern.convert_any" }]],
    [count, [{ op: "global.get", index: global(globals.count) }]],
    [messageLength, [...message, { op: "array.len" }]],
    [messageChar, [...message, get(1), { op: "array.get", typeIdx: stringArray.typeIndex }]],
    [observed, [{ op: "global.get", index: global(globals.observed) }]],
  ];
  for (const [token, body] of bodies) tx.fillFunction(token, { locals: [], body });
  for (const [name, token] of Object.entries({
    run: entry,
    step,
    count,
    observed,
    isTypeError,
    messageLength,
    messageChar,
    undefined: undefinedValue,
  }))
    tx.defineExport("export:" + name, name, token);
  tx.defineExport("export:tag", "tag", tag);
  tx.seal();
  return emitBinary(module);
}

/** The lane functions a source kernel exports next to `run` and `step`; its callee may call them by index. */
export interface GeneratorLaneFunctions {
  readonly box: number;
  readonly unbox: number;
  readonly isNumber: number;
  readonly undefined: number;
}

/**
 * Source mode: the native generator planner and resource over `input`, with zero imports. The frame's bridges and the
 * lane operations share one set of functions, as #7874's binder must: one boxed-number struct backs `box`, `unbox`
 * and `isNumber`, filled with the production number bodies, and one undefined global backs both the
 * `async.value.undefined` bridge and the `undefined` export. `callee` builds the body of the plan's one call target.
 */
export function nativeGeneratorSourceKernel(
  input: PreparedNativeFrameInput,
  callee?: (lane: GeneratorLaneFunctions) => Instr[],
): Uint8Array {
  const outcome = planPreparedNativeGeneratorFrame(input);
  if (outcome.kind !== "planned") throw Error(outcome.detail);
  const plan = outcome.plan;
  const { module, tx, fn } = frameKernelLedger();
  const entry = fn(plan.primary.bindingId, plan.primary.params as ValType[], [ext]);
  const reserved = reservePreparedNativeGeneratorFrame(tx, input, entry);
  const boxType = tx.reserveType("number", buildBoxNumberType());
  const boolType = tx.reserveType("bool", buildBoxBooleanType());
  const error = tx.reserveType("error", { kind: "struct", name: "TypeError", fields: kernelTypeErrorFields });
  const unit = tx.reserveType("unit", { kind: "struct", name: "unit", fields: [] });
  const stringArray = tx.reserveType("string", { kind: "array", name: "kernelString", element: i32, mutable: false });
  const tag = tx.reserveTag("exception", { params: [ext], results: [] }, { kind: "defined", name: "exception" });
  if (tag.kind !== "tag") throw Error("kernel requires a defined tag");
  const lane = {
    box: fn("box", [{ kind: "f64" }], [ext]),
    unbox: fn("unbox", [ext], [{ kind: "f64" }]),
    isNumber: fn("isNumber", [ext], [i32]),
    undefined: fn("undefined", [], [ext]),
  };
  const construct = fn("newTypeError", [ext], [ext]);
  const isTypeError = fn("isTypeError", [ext], [i32]);
  const step = fn("step", [ext, i32, ext], [ext, i32]);
  // The realm's generator object is out of kernel scope: creation answers the frame, which `step` resumes.
  const stepTypeIdx = tx.internFunctionType([any, i32, ext], [ext, i32], "$GeneratorStep");
  const create = fn("createGenerator", [ext, any, { kind: "ref_null", typeIdx: stepTypeIdx }], [ext]);
  const call = plan.calls[0];
  const target = call ? fn("callee", call.params, call.results) : undefined;
  const globals = {
    errorName: tx.reserveGlobal("global:error-name", "errorName", ext, false),
    message: tx.reserveGlobal("global:message", "message", ext, false),
    undefined: tx.reserveGlobal("global:undefined", "undefined", ext, false),
  };
  tx.freezeReservations();
  fillPreparedNativeGeneratorFrame(tx, reserved, {
    tag,
    typeError: { construct, message: [{ op: "global.get", index: tx.physicalIndex(globals.message) }] },
    bridges: new Map([
      ["number.box", lane.box],
      ["number.unbox", lane.unbox],
      ["async.value.undefined", lane.undefined],
    ]),
    calls: new Map(call && target ? [[call.referenceKey, target]] : []),
    generators: { create, stepTypeIdx },
    assertAccepted() {
      // Kernel scope only: whole-program inventory and admission are #7874's.
    },
  });
  tx.fillFunction(lane.box, { locals: buildBoxNumberLocals(), body: buildBoxNumberBody(boxType.typeIndex) });
  tx.fillFunction(lane.unbox, {
    locals: buildUnboxNumberLocals(),
    body: buildUnboxNumberBody(boxType.typeIndex, boolType.typeIndex, {
      kind: "absent",
      evidence: "selected-primitive-only",
    }),
  });
  tx.fillFunction(lane.isNumber, { locals: [], body: buildTypeofNumberBody(boxType.typeIndex) });
  tx.fillFunction(lane.undefined, {
    locals: [],
    body: [{ op: "global.get", index: tx.physicalIndex(globals.undefined) }],
  });
  tx.fillFunction(step, { locals: [], body: stepBody(reserved.frame.typeIndex, reserved.resume.handle) });
  tx.fillFunction(create, { locals: [], body: [get(1), { op: "extern.convert_any" }] });
  if (target) {
    if (!callee) throw Error("a planned call needs its callee body");
    const { box, unbox, isNumber, undefined: undefinedValue } = lane;
    const body = callee({
      box: box.handle,
      unbox: unbox.handle,
      isNumber: isNumber.handle,
      undefined: undefinedValue.handle,
    });
    tx.fillFunction(target, { locals: [], body });
  }
  fillKernelTypeError(tx, { error, errorName: globals.errorName, construct, isTypeError });
  tx.fillGlobal(globals.errorName, kernelText(stringArray, "TypeError"));
  tx.fillGlobal(globals.message, kernelText(stringArray, "Generator is already running"));
  tx.fillGlobal(globals.undefined, [{ op: "struct.new", typeIdx: unit.typeIndex }, { op: "extern.convert_any" }]);
  for (const [name, token] of Object.entries({ run: entry, step, isTypeError, ...lane }))
    tx.defineExport("export:" + name, name, token);
  tx.seal();
  return emitBinary(module);
}
