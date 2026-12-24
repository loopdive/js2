// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8565) A DisposableStack or (#8898) an AsyncDisposableStack, the bodies of `js.object.create-disposable-stack`,
 * `js.object.create-async-disposable-stack` and `js.object.disposable-stack-*`: an ordinary object with two private
 * slots, [[DisposableState]] (whether it is disposed) and its [[DisposeCapability]]. The capability is a record of its
 * own, which `move` hands to the new stack: what a call that began before adds to it is then the new stack's.
 * `js.object.dispose-capability-*` read and write its resources, a list linked from the last one added (`null` when
 * empty), whose elements only `program/dynamic-dispose.ts` and `async/async-disposal.ts` read.
 */
import type { RealmBrand } from "../../../shared/contracts/realm-brands.js";
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { objectFlags, testBrand } from "./ordinary-object-descriptor-common.js";
import { nativeObjectHeader } from "./ordinary-object-storage-bodies.js";
import type { SourceObjectDefinition } from "./source-object-bodies.js";

/** The private slots in field order, as offsets from the carrier's first. */
export const DISPOSABLE_SLOT = Object.freeze({ disposed: 0, capability: 1 } as const);
/** The one field of a DisposeCapability Record. */
const RESOURCES = 0;

export interface DisposableOperands {
  readonly stackTypeIdx: number;
  /** (#8480) The index of the carrier's first private slot. */
  readonly firstSlot: number;
  readonly capabilityTypeIdx: number;
}
export interface DisposableCreateOperands extends DisposableOperands {
  readonly objectTypeIdx: number;
  readonly mapTypeIdx: number;
  /** The realm's initializer and the global holding the stack's prototype once it has run. */
  readonly initializer: FuncHandle;
  readonly prototype: number;
  readonly brand: RealmBrand;
}

const get = (index: number): NeutralInstr => ({ op: "local.get", index });
const i32 = (value: number): NeutralInstr => ({ op: "i32.const", value });

/** Param 0 cast to the struct type `typeIdx`. */
const receiver = (typeIdx: number): NeutralInstr[] => [
  get(0),
  { op: "value.to_object" },
  { op: "object.as", type: typeIdx },
];
const read = (d: DisposableOperands, slot: keyof typeof DISPOSABLE_SLOT): NeutralInstr[] => [
  ...receiver(d.stackTypeIdx),
  { op: "record.get", type: d.stackTypeIdx, field: d.firstSlot + DISPOSABLE_SLOT[slot] },
];

/** `(capability) -> stack`: a new pending stack over `capability`, or, for `null`, over a new one without resources. */
export const buildDisposableCreate = (d: DisposableCreateOperands): SourceObjectDefinition => ({
  locals: [],
  body: [
    { op: "call", funcIdx: d.initializer },
    ...nativeObjectHeader(d, [{ op: "global.get", index: d.prototype }], d.brand),
    i32(0),
    get(0),
    { op: "object.is_null" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "externref" } },
      then: [{ op: "value.null" }, { op: "record.new", type: d.capabilityTypeIdx }, { op: "value.from_object" }],
      else: [get(0)],
    },
    { op: "record.new", type: d.stackTypeIdx },
    { op: "value.from_object" },
  ],
});

/** `(stack) -> slot`: the private slot `slot` of the stack. */
export const buildDisposableSlot = (
  d: DisposableOperands,
  slot: keyof typeof DISPOSABLE_SLOT,
): SourceObjectDefinition => ({ locals: [], body: read(d, slot) });

/** `(stack) -> capability`: the stack's capability, as it becomes disposed; no operation reads the slot after that. */
export const buildDisposableTake = (d: DisposableOperands): SourceObjectDefinition => ({
  locals: [],
  body: [
    ...receiver(d.stackTypeIdx),
    i32(1),
    { op: "record.set", type: d.stackTypeIdx, field: d.firstSlot + DISPOSABLE_SLOT.disposed },
    ...read(d, "capability"),
  ],
});

/** `(capability) -> resources`. */
export const buildCapabilityResources = (d: DisposableOperands): SourceObjectDefinition => ({
  locals: [],
  body: [...receiver(d.capabilityTypeIdx), { op: "record.get", type: d.capabilityTypeIdx, field: RESOURCES }],
});

/** `(capability, resources)`: the capability's resources written. */
export const buildCapabilityPush = (d: DisposableOperands): SourceObjectDefinition => ({
  locals: [],
  body: [...receiver(d.capabilityTypeIdx), get(1), { op: "record.set", type: d.capabilityTypeIdx, field: RESOURCES }],
});

/**
 * The `disposed` getter `(this) -> boolean` of the stacks branded `brand`; `incompatible` for any other receiver. Both
 * stacks have the one carrier, so its type does not tell them apart.
 */
export const buildDisposedGetter = (
  d: DisposableOperands & { readonly objectTypeIdx: number },
  brand: RealmBrand,
  boxedBooleanTypeIdx: number,
  incompatible: readonly NeutralInstr[],
): SourceObjectDefinition => ({
  locals: [],
  body: [
    get(0),
    { op: "value.to_object" },
    { op: "object.is", type: d.stackTypeIdx },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: testBrand(objectFlags(d.objectTypeIdx, [get(0)]), brand),
      else: [i32(0)],
    },
    { op: "i32.eqz" },
    { op: "if", blockType: { kind: "empty" }, then: [...incompatible] },
    ...read(d, "disposed"),
    { op: "record.new", type: boxedBooleanTypeIdx },
    { op: "value.from_object" },
  ],
});
