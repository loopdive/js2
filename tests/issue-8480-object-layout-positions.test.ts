// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8480) The private slots of the realm's exotic objects start where the ordinary object's fields end: with two more
 * ordinary fields every slot access of every body moves by two, and nothing else changes.
 */
import { describe, expect, it } from "vitest";
import { firstSlot, reserveSlotCarrier } from "../src/backend/wasmgc/resources/native-slot-carriers.js";
import { createEmptyModule } from "../src/ir/types.js";
import * as buffers from "../src/runtime/wasmgc/values/realm-buffer-bodies.js";
import * as collections from "../src/runtime/wasmgc/values/realm-collection-bodies.js";
import * as disposables from "../src/runtime/wasmgc/values/realm-disposable-bodies.js";
import { readRealmDateTime, writeRealmDateTime } from "../src/runtime/wasmgc/values/realm-date-bodies.js";
import * as generators from "../src/runtime/wasmgc/values/realm-generator-bodies.js";
import * as iterators from "../src/runtime/wasmgc/values/realm-iterator-bodies.js";
import * as promises from "../src/runtime/wasmgc/values/realm-promise-bodies.js";
import { derivedConstructorPrototype } from "../src/runtime/wasmgc/values/builtin-function-bodies.js";
import { buildPrimitiveWrapperDataDefinition } from "../src/runtime/wasmgc/values/primitive-wrapper-bodies.js";
import { buildLinkConstructorHeritageDefinition } from "../src/runtime/wasmgc/values/source-function-object-bodies.js";
import { buildStringOwnKeysDefinition } from "../src/runtime/wasmgc/values/string-own-keys-body.js";
import type { LoweredInstr } from "../src/wasm/model/neutral-instructions.js";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";
import type { FieldDef } from "../src/wasm/model/module-records.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { neutralToGc } from "../src/wasm/physical/neutral-to-gc.js";

const I32: FieldDef = { name: "field", type: { kind: "i32" }, mutable: true };

function ordinaryCarrier(fields: number, final: boolean) {
  const tx = new PhysicalModuleReservations(createEmptyModule());
  const object = tx.reserveType("object", {
    kind: "struct",
    name: "$Object",
    final,
    superTypeIdx: -1, // an explicit root, the one kind of parentless type that can be extended
    fields: Array(fields).fill(I32),
  });
  return { tx, object };
}

describe("reserveSlotCarrier (#8480)", () => {
  it.each([6, 7])("puts the slots after the %i ordinary fields", (count) => {
    const { tx, object } = ordinaryCarrier(count, false);
    const slot: FieldDef = { name: "[[Slot]]", type: { kind: "i64" }, mutable: false };
    const carrier = reserveSlotCarrier(tx, "carrier", "$Carrier", object, [slot]).object;
    expect(firstSlot(object)).toBe(count);
    expect(carrier).toMatchObject({ kind: "struct", final: true, superTypeIdx: object.typeIndex });
    expect(carrier.kind === "struct" && carrier.fields).toHaveLength(count + 1);
    expect(carrier.kind === "struct" && carrier.fields[count]).toStrictEqual(slot);
  });
  it("refuses an ordinary carrier that takes no subtypes", () => {
    const { tx, object } = ordinaryCarrier(6, true);
    expect(() => reserveSlotCarrier(tx, "carrier", "$Carrier", object, [I32])).toThrow("$Carrier needs the extensible");
  });
});

/** The carrier's type; every other operand is a distinct index no body mistakes for it. */
const CARRIER = 900;
/** Any operand a body asks for: a number of its own, or for the throwers nothing. */
const operands = <T extends object>(known: Partial<T>): T =>
  new Proxy(known, {
    get: (target, key) => (key in target ? target[key as keyof T] : String(key).startsWith("throw") ? () => [] : 1),
  }) as T;
type Body = (firstSlot: number) => readonly LoweredInstr[];

const BODIES: Readonly<Record<string, Body>> = {
  "date-time": (slot) => readRealmDateTime(CARRIER, slot).body,
  "set-date-time": (slot) => writeRealmDateTime(CARRIER, slot).body,
  "derived constructor": (slot) => derivedConstructorPrototype(CARRIER, slot, []),
  wrapper: (slot) =>
    buildPrimitiveWrapperDataDefinition({
      kind: "Number",
      objectTypeIdx: 0,
      propMapTypeIdx: 1,
      wrapperTypeIdx: CARRIER,
      firstSlot: slot,
      initialCapacity: 8,
    }).body,
  "string own keys": (slot) =>
    buildStringOwnKeysDefinition({
      propEntryType: 0,
      symbolType: 1,
      arrayIndex: 2,
      objectType: 3,
      stringType: CARRIER,
      firstSlot: slot,
      propMapType: 4,
      anyStringType: 5,
      listType: 6,
      indexKey: 7,
      entryBefore: 8,
    }).body,
  ...ofCarrier<iterators.IteratorOperands>("iteratorTypeIdx", {
    "iterator object": (d) => iterators.buildIteratorField(d, "object"),
    "iterator index": (d) => iterators.buildIteratorField(d, "index"),
    "iterator kind": (d) => iterators.buildIteratorField(d, "kind"),
    "iterator advance": iterators.buildIteratorAdvance,
  }),
  ...ofCarrier<generators.GeneratorOperands>("generatorTypeIdx", {
    "generator resume": generators.buildGeneratorResume,
    "generator done": generators.buildGeneratorDone,
  }),
  ...ofCarrier<promises.PromiseOperands>("promiseTypeIdx", {
    "promise state": promises.buildPromiseState,
    "promise result": promises.buildPromiseResult,
    "promise settle": promises.buildPromiseSettle,
    "promise react": promises.buildPromiseReact,
  }),
  ...ofCarrier<collections.CollectionOperands>("collectionTypeIdx", {
    "collection find": collections.buildCollectionFind,
    "collection next": collections.buildCollectionNext,
    "collection entry": collections.buildCollectionEntry,
    "collection put": collections.buildCollectionPut,
    "collection remove": collections.buildCollectionRemove,
    "collection clear": collections.buildCollectionClear,
    "collection size": (d) => collections.buildCollectionSize(d, 1, 1 as never, []),
  }),
  ...ofCarrier<disposables.DisposableOperands>("stackTypeIdx", {
    "stack disposed": (d) => disposables.buildDisposableSlot(d, "disposed"),
    "stack capability": (d) => disposables.buildDisposableSlot(d, "capability"),
    "stack take": disposables.buildDisposableTake,
    "stack disposed getter": (d) => disposables.buildDisposedGetter(d, 1, []),
  }),
  ...ofCarrier<buffers.RealmBufferOperands>("bufferTypeIdx", {
    "buffer detach": buffers.buildArrayBufferDetachDefinition,
    "view create": buffers.buildDataViewCreateDefinition,
    "view length": buffers.buildDataViewLengthDefinition,
    "view get": buffers.buildDataViewGetDefinition,
    "view set": buffers.buildDataViewSetDefinition,
    "buffer slice": buffers.buildBufferSliceCopy,
  }),
};

function ofCarrier<T extends { readonly firstSlot: number }>(
  type: keyof T,
  bodies: Readonly<Record<string, (d: T) => { readonly body: LoweredInstr[] }>>,
): Record<string, Body> {
  return Object.fromEntries(
    Object.entries(bodies).map(([name, build]) => [
      name,
      (slot: number) => build(operands<T>({ [type]: CARRIER, firstSlot: slot } as Partial<T>)).body,
    ]),
  );
}

/** The body's WasmGC instructions in order, with the ordinary fields' end `slot` taken off each slot access. */
function relative(body: readonly LoweredInstr[], slot: number): { instructions: string[]; slots: number } {
  let slots = 0;
  const instructions: string[] = [];
  walkInstructions(neutralToGc(body), (instr) => {
    const access = (instr.op === "struct.get" || instr.op === "struct.set") && instr.typeIdx === CARRIER;
    const offset = access ? instr.fieldIdx - slot : -1;
    if (offset >= 0) slots++;
    instructions.push(offset >= 0 ? `${instr.op} slot ${offset}` : instr.op);
  });
  return { instructions, slots };
}

describe("slot accesses follow the ordinary object's field count (#8480)", () => {
  it.each(Object.keys(BODIES))("%s", (name) => {
    // From seven fields on, a new object also gets its empty list of private elements (#8385).
    const [seven, nine] = [7, 9].map((slot) => relative(BODIES[name]!(slot), slot));
    expect(seven!.slots).toBeGreaterThan(0);
    expect(nine).toStrictEqual(seven);
  });

  it.each([6, 8])("the link of a derived constructor copies all %i ordinary fields of its bag", (count) => {
    const kernel = operands<Parameters<typeof buildLinkConstructorHeritageDefinition>[0]>({
      objectTypeIdx: CARRIER,
      firstSlot: count,
    });
    const copied: number[] = [];
    walkInstructions(neutralToGc(buildLinkConstructorHeritageDefinition(kernel, 901).body), (instr) => {
      if (instr.op === "struct.get" && instr.typeIdx === CARRIER) copied.push(instr.fieldIdx);
    });
    expect(copied).toStrictEqual(Array.from({ length: count }, (_, field) => field));
  });
});
