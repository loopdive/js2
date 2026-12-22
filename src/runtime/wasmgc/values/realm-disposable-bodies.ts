// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8565) A DisposableStack, the bodies of `js.object.create-disposable-stack` and `js.object.disposable-stack-*`: an
 * ordinary object with two private slots, [[DisposableState]] (whether it is disposed) and the resources of its
 * [[DisposeCapability]], a list linked from the last one added (`null` when empty), whose elements only
 * `dynamic-disposable-stacks.ts` reads.
 */
import type { FuncHandle, Instr } from "../../../wasm/model/instructions.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import { nativeObjectHeader } from "./ordinary-object-storage-bodies.js";
import type { SourceObjectDefinition } from "./source-object-bodies.js";

export const DISPOSABLE_FIELD = Object.freeze({
  disposed: OBJECT_FIELD.nextSeq + 1,
  resources: OBJECT_FIELD.nextSeq + 2,
} as const);

export interface DisposableOperands {
  readonly stackTypeIdx: number;
}
export interface DisposableCreateOperands extends DisposableOperands {
  readonly objectTypeIdx: number;
  readonly mapTypeIdx: number;
  /** The realm's initializer and the global holding %DisposableStack.prototype% once it has run. */
  readonly initializer: FuncHandle;
  readonly prototype: number;
  readonly brand: number;
}

const get = (index: number): Instr => ({ op: "local.get", index });
const i32 = (value: number): Instr => ({ op: "i32.const", value });

/** The stack in param 0, cast. */
const stack = (d: DisposableOperands): Instr[] => [
  get(0),
  { op: "any.convert_extern" },
  { op: "ref.cast", typeIdx: d.stackTypeIdx },
];
const read = (d: DisposableOperands, field: keyof typeof DISPOSABLE_FIELD): Instr[] => [
  ...stack(d),
  { op: "struct.get", typeIdx: d.stackTypeIdx, fieldIdx: DISPOSABLE_FIELD[field] },
];
const write = (d: DisposableOperands, field: keyof typeof DISPOSABLE_FIELD, value: Instr): Instr[] => [
  ...stack(d),
  value,
  { op: "struct.set", typeIdx: d.stackTypeIdx, fieldIdx: DISPOSABLE_FIELD[field] },
];

/** `(resources) -> stack`: a new pending stack over `resources`. */
export const buildDisposableCreate = (d: DisposableCreateOperands): SourceObjectDefinition => ({
  locals: [],
  body: [
    { op: "call", funcIdx: d.initializer },
    ...nativeObjectHeader(d.objectTypeIdx, d.mapTypeIdx, [{ op: "global.get", index: d.prototype }], d.brand),
    i32(0),
    get(0),
    { op: "struct.new", typeIdx: d.stackTypeIdx },
    { op: "extern.convert_any" },
  ],
});

/** `(stack) -> slot`: the private slot `field` of the stack. */
export const buildDisposableField = (
  d: DisposableOperands,
  field: keyof typeof DISPOSABLE_FIELD,
): SourceObjectDefinition => ({ locals: [], body: read(d, field) });

/** `(stack, resources)`: the stack's resources written. */
export const buildDisposablePush = (d: DisposableOperands): SourceObjectDefinition => ({
  locals: [],
  body: write(d, "resources", get(1)),
});

/** `(stack) -> resources`: the stack's resources, which it gives up as it becomes disposed. */
export const buildDisposableTake = (d: DisposableOperands): SourceObjectDefinition => ({
  locals: [],
  body: [...read(d, "resources"), ...write(d, "disposed", i32(1)), ...write(d, "resources", { op: "ref.null.extern" })],
});

/** The `disposed` getter `(this) -> boolean`; `incompatible` for a receiver that is no stack. */
export const buildDisposedGetter = (
  d: DisposableOperands,
  boxedBooleanTypeIdx: number,
  incompatible: readonly Instr[],
): SourceObjectDefinition => ({
  locals: [],
  body: [
    get(0),
    { op: "any.convert_extern" },
    { op: "ref.test", typeIdx: d.stackTypeIdx },
    { op: "i32.eqz" },
    { op: "if", blockType: { kind: "empty" }, then: [...incompatible] },
    ...read(d, "disposed"),
    { op: "struct.new", typeIdx: boxedBooleanTypeIdx },
    { op: "extern.convert_any" },
  ],
});
