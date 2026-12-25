// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8038) A generator object (§27.5): an ordinary object with three private slots, its function's native frame, that
 * frame's step `(frame, mode, sent) -> (value, completion)` and how the last resume completed (`STEP_COMPLETION`).
 * Every generator function has its own frame struct, so the object holds the frame as `anyref` with the one step that
 * casts it back (`prepared-native-generator-frame.ts`); the frame itself keeps [[GeneratorState]] and throws for a
 * running generator. [[GeneratorDone]] records the step's completion: the frame's own completed state sits behind its
 * per-function type, which only the step can cast to.
 */
import { REALM_BRAND, type RealmBrand } from "../../../shared/contracts/realm-brands.js";
import { STEP_COMPLETION, type SuspensionMark } from "../../../shared/contracts/frame-auxiliaries.js";
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { kernelGetInto } from "./kernel-get-body.js";
import {
  NATIVE_OBJECT_INITIAL_CAPACITY,
  nativeObjectHeader,
  ordinaryObjectStorageFields,
} from "./ordinary-object-storage-bodies.js";
import { abortOnProxy, type ProxyOperand } from "./proxy-realm-bodies.js";
import type { SourceObjectDefinition } from "./source-object-bodies.js";

/** The private slots in field order, as offsets from the carrier's first. */
const GENERATOR_SLOT = Object.freeze({ frame: 0, step: 1, done: 2 } as const);

export interface GeneratorOperands {
  readonly generatorTypeIdx: number;
  /** (#8480) The index of the carrier's first private slot. */
  readonly firstSlot: number;
  readonly stepTypeIdx: number;
}
export interface GeneratorCreateOperands extends GeneratorOperands, ProxyOperand {
  readonly objectTypeIdx: number;
  readonly mapTypeIdx: number;
  /** The realm's initializer and the global holding %GeneratorPrototype% once it has run. */
  readonly initializer: FuncHandle;
  readonly prototype: number;
  readonly brand: RealmBrand;
  /** The kernel's [[Get]] `(object, key, receiver) -> (status, value)`, its `match`, and the key `prototype`. */
  readonly get: FuncHandle;
  readonly match: FuncHandle;
  readonly prototypeKey: readonly NeutralInstr[];
  /** (#9247) What the realm records of a link to the object in the local `prototype`. */
  readonly recordLink: (prototype: number) => NeutralInstr[];
}

const get = (index: number): PlainInstr => ({ op: "local.get", index });
const GENERATOR = 0;

/** The generator object in param 0, cast. */
const generator = (d: GeneratorOperands): NeutralInstr[] => [
  get(GENERATOR),
  { op: "value.to_object" },
  { op: "object.as", type: d.generatorTypeIdx },
];

/**
 * `(function, frame, step) -> generator`: a new generator object over a suspended frame (§27.5.3.1 step 2,
 * OrdinaryCreateFromConstructor): its [[Prototype]] is the generator function's `prototype` where that is an ordinary
 * object, %GeneratorPrototype% where it is no object; a function or a proxy as `prototype` (no ordinary object) is
 * the run-time abort.
 */
export function buildGeneratorCreate(d: GeneratorCreateOperands): SourceObjectDefinition {
  const PROTOTYPE = 3;
  const object = (value: readonly NeutralInstr[]): NeutralInstr[] => [
    ...value,
    { op: "value.to_object" },
    { op: "object.as", type: d.objectTypeIdx },
  ];
  return {
    locals: [{ name: "prototype", type: { kind: "externref" } }],
    body: [
      { op: "call", funcIdx: d.initializer },
      ...kernelGetInto(d.get, [get(0), ...structuredClone(d.prototypeKey), get(0)], PROTOTYPE),
      ...d.recordLink(PROTOTYPE),
      get(PROTOTYPE),
      { op: "value.to_object" },
      { op: "object.is", type: d.objectTypeIdx },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "ref", typeIdx: d.objectTypeIdx } },
        then: object([get(PROTOTYPE)]),
        else: [
          get(PROTOTYPE),
          { op: "call", funcIdx: d.match },
          { op: "if", blockType: { kind: "empty" }, then: [{ op: "unreachable" }] },
          ...abortOnProxy(d, PROTOTYPE),
          ...object([{ op: "global.get", index: d.prototype }]),
        ],
      },
      ...ordinaryObjectStorageFields(d.mapTypeIdx, NATIVE_OBJECT_INITIAL_CAPACITY, d.firstSlot, d.brand),
      get(1),
      get(2),
      { op: "i32.const", value: 0 },
      { op: "record.new", type: d.generatorTypeIdx },
      { op: "value.from_object" },
    ],
  };
}

/** `(generator, sent, mode) -> value`: one step of the generator's frame, recording how it completed. */
export function buildGeneratorResume(d: GeneratorOperands): SourceObjectDefinition {
  const [VALUE, DONE] = [3, 4];
  const locals: LocalDef[] = [
    { name: "value", type: { kind: "externref" } },
    { name: "done", type: { kind: "i32" } },
  ];
  return {
    locals,
    body: [
      ...generator(d),
      { op: "record.get", type: d.generatorTypeIdx, field: d.firstSlot + GENERATOR_SLOT.frame },
      get(2),
      get(1),
      ...generator(d),
      { op: "record.get", type: d.generatorTypeIdx, field: d.firstSlot + GENERATOR_SLOT.step },
      { op: "function.call", type: d.stepTypeIdx },
      { op: "local.set", index: DONE },
      { op: "local.set", index: VALUE },
      ...generator(d),
      get(DONE),
      { op: "record.set", type: d.generatorTypeIdx, field: d.firstSlot + GENERATOR_SLOT.done },
      get(VALUE),
    ],
  };
}

const completion = (d: GeneratorOperands): NeutralInstr[] => [
  ...generator(d),
  { op: "record.get", type: d.generatorTypeIdx, field: d.firstSlot + GENERATOR_SLOT.done },
];

/**
 * `(generator) -> done`: whether the generator's last resume completed it, (#8139) asked only where it stopped at no
 * marked suspension ({@link buildGeneratorMarked}), so that its completion is the Boolean itself.
 */
export function buildGeneratorDone(d: GeneratorOperands): SourceObjectDefinition {
  return { locals: [], body: completion(d) };
}

/**
 * `(generator) -> marked`: whether its last resume stopped at a suspension with `mark`: (#8139) a `yield*`'s yield of
 * its inner result object, (#8386) an async generator's `await`.
 */
export function buildGeneratorMarked(d: GeneratorOperands, mark: SuspensionMark): SourceObjectDefinition {
  return {
    locals: [],
    body: [...completion(d), { op: "i32.const", value: STEP_COMPLETION[mark] }, { op: "i32.eq" }],
  };
}

/**
 * (#8386) `(record) -> generator`: a new async generator object (§27.6), the same carrier under its own brand: its frame
 * slot holds the record its driver keeps (`dynamic-async-generators.ts`), whose coroutine holds the frame, and it has no
 * step.
 */
export function buildAsyncGeneratorCreate(
  d: GeneratorOperands & Pick<GeneratorCreateOperands, "objectTypeIdx" | "mapTypeIdx" | "initializer" | "prototype">,
): SourceObjectDefinition {
  return {
    locals: [],
    body: [
      { op: "call", funcIdx: d.initializer },
      ...nativeObjectHeader(d, [{ op: "global.get", index: d.prototype }], REALM_BRAND.asyncGenerator),
      get(0),
      { op: "value.to_object" },
      { op: "object.null", type: d.stepTypeIdx },
      { op: "i32.const", value: 0 },
      { op: "record.new", type: d.generatorTypeIdx },
      { op: "value.from_object" },
    ],
  };
}

/** (#8386) `(generator) -> record`: the record an async generator object holds. */
export function buildAsyncGeneratorRecord(d: GeneratorOperands): SourceObjectDefinition {
  return {
    locals: [],
    body: [
      ...generator(d),
      { op: "record.get", type: d.generatorTypeIdx, field: d.firstSlot + GENERATOR_SLOT.frame },
      { op: "value.from_object" },
    ],
  };
}
