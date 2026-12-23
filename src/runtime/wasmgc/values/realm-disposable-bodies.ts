// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8565) A DisposableStack, the bodies of `js.object.create-disposable-stack` and `js.object.disposable-stack-*`: an
 * ordinary object with two private slots, [[DisposableState]] (whether it is disposed) and its [[DisposeCapability]].
 * The capability is a record of its own, which `move` hands to the new stack: what a call that began before adds to it
 * is then the new stack's. `js.object.dispose-capability-*` read and write its resources, a list linked from the last
 * one added (`null` when empty), whose elements only `dynamic-dispose.ts` reads.
 */
import type { RealmBrand } from "../../../shared/contracts/realm-brands.js";
import type { FuncHandle, Instr } from "../../../wasm/model/instructions.js";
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
  /** The realm's initializer and the global holding %DisposableStack.prototype% once it has run. */
  readonly initializer: FuncHandle;
  readonly prototype: number;
  readonly brand: RealmBrand;
}

const get = (index: number): Instr => ({ op: "local.get", index });
const i32 = (value: number): Instr => ({ op: "i32.const", value });

/** Param 0 cast to the struct type `typeIdx`. */
const receiver = (typeIdx: number): Instr[] => [get(0), { op: "any.convert_extern" }, { op: "ref.cast", typeIdx }];
const read = (d: DisposableOperands, slot: keyof typeof DISPOSABLE_SLOT): Instr[] => [
  ...receiver(d.stackTypeIdx),
  { op: "struct.get", typeIdx: d.stackTypeIdx, fieldIdx: d.firstSlot + DISPOSABLE_SLOT[slot] },
];

/** `(capability) -> stack`: a new pending stack over `capability`, or, for `null`, over a new one without resources. */
export const buildDisposableCreate = (d: DisposableCreateOperands): SourceObjectDefinition => ({
  locals: [],
  body: [
    { op: "call", funcIdx: d.initializer },
    ...nativeObjectHeader(d.objectTypeIdx, d.mapTypeIdx, [{ op: "global.get", index: d.prototype }], d.brand),
    i32(0),
    get(0),
    { op: "ref.is_null" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "externref" } },
      then: [
        { op: "ref.null.extern" },
        { op: "struct.new", typeIdx: d.capabilityTypeIdx },
        { op: "extern.convert_any" },
      ],
      else: [get(0)],
    },
    { op: "struct.new", typeIdx: d.stackTypeIdx },
    { op: "extern.convert_any" },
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
    { op: "struct.set", typeIdx: d.stackTypeIdx, fieldIdx: d.firstSlot + DISPOSABLE_SLOT.disposed },
    ...read(d, "capability"),
  ],
});

/** `(capability) -> resources`. */
export const buildCapabilityResources = (d: DisposableOperands): SourceObjectDefinition => ({
  locals: [],
  body: [...receiver(d.capabilityTypeIdx), { op: "struct.get", typeIdx: d.capabilityTypeIdx, fieldIdx: RESOURCES }],
});

/** `(capability, resources)`: the capability's resources written. */
export const buildCapabilityPush = (d: DisposableOperands): SourceObjectDefinition => ({
  locals: [],
  body: [
    ...receiver(d.capabilityTypeIdx),
    get(1),
    { op: "struct.set", typeIdx: d.capabilityTypeIdx, fieldIdx: RESOURCES },
  ],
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
