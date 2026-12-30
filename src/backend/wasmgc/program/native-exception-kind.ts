// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type {
  PhysicalModuleReservations,
  TagImportReservation,
  TagReservation,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";
import { THROWN_SLOT, THROWN_VALUE_EXPORTS } from "../../../shared/contracts/thrown-value-abi.js";
import {
  REALM_RAISED_ERROR,
  REALM_RANGE_ERROR,
  REALM_TYPE_ERROR,
} from "../../../shared/contracts/realm-error-contracts.js";
import { buildStdoutCharDefinition } from "../../../runtime/wasmgc/values/stdout-bodies.js";
import { kernelGetInto } from "../../../runtime/wasmgc/values/kernel-get-body.js";
import {
  nativeBuiltinFunctionOperands,
  type NativeBuiltinFunctionReservations,
} from "../resources/native-builtin-functions.js";
import { nativeStringLiteralInstrs } from "../resources/native-string-literals.js";
import type { NativeStringFlattenReservations } from "../resources/native-string-flatten.js";
import type { NativeRealmReservations, EmittedNativeRealmSlots } from "./native-realm.js";
import type { NativeStringValueReservations } from "./native-string-values.js";

const { kind: KIND, unit: CHAR, tag: TAG } = THROWN_VALUE_EXPORTS;
const missing: NeutralInstr[] = [{ op: "i32.const", value: -1 }, { op: "return" }];
const payload: NeutralInstr[] = [{ op: "local.get", index: 0 }, { op: "value.to_object" }];

function fieldIndex({ object }: TypeReservation, name: string): number {
  if (object.kind !== "struct") throw new Error("exception reader: the error layout is no record");
  return object.fields.findIndex((field) => field.name === name);
}

/** (#10075) The operations that only make the runtime's own errors. */
const ERROR_MAKERS: ReadonlySet<string> = new Set([REALM_TYPE_ERROR, REALM_RANGE_ERROR, REALM_RAISED_ERROR]);

/** Whether the program can throw an object with properties. */
const looksIntoObjects = ({ requirements: { description, source } }: NativeRealmReservations): boolean =>
  source !== undefined ||
  description.globalKeys !== undefined ||
  description.intrinsics.length > 0 ||
  description.features.some((feature) => !ERROR_MAKERS.has(feature));

const slotIs = (slot: number): NeutralInstr[] => [
  { op: "local.get", index: 1 },
  { op: "i32.const", value: slot },
  { op: "i32.eq" },
];

/**
 * Puts what a slot of an object holds in the place of the value, or answers that it holds none.
 * A thrown function must never identify itself as an instance by its own name.
 * Let failed lookups propagate so the host discards both slots on a throwing getter.
 */
function readObject(
  tx: PhysicalModuleReservations,
  realm: NativeRealmReservations,
  kernel: NativeBuiltinFunctionReservations,
): NeutralInstr[] {
  const { strings } = realm.strings;
  const { objectTypeIdx } = nativeBuiltinFunctionOperands(tx, kernel);
  const read = (key: string): NeutralInstr[] =>
    strings.literals.some(({ text }) => text === key)
      ? kernelGetInto(
          kernel.functions.get.handle,
          [
            { op: "local.get", index: 0 },
            ...nativeStringLiteralInstrs(tx, strings, key),
            { op: "value.from_object" },
            { op: "local.get", index: 0 },
          ],
          0,
        )
      : [...missing];
  const errorType = realm.substrate.errors.type;
  const errorField = (name: string): NeutralInstr[] => [
    ...payload,
    { op: "object.as", type: errorType.typeIndex },
    { op: "record.get", type: errorType.typeIndex, field: fieldIndex(errorType, name) },
    { op: "local.set", index: 0 },
  ];
  const bySlot = (message: NeutralInstr[], others: NeutralInstr[]): NeutralInstr[] => [
    ...slotIs(THROWN_SLOT.message),
    { op: "if", blockType: { kind: "empty" }, then: message, else: others },
  ];
  const readMember: NeutralInstr[] = [
    ...payload,
    { op: "object.is", type: objectTypeIdx },
    { op: "i32.eqz" },
    { op: "if", blockType: { kind: "empty" }, then: [...missing] },
    ...bySlot(read("message"), [
      ...slotIs(THROWN_SLOT.constructorName),
      { op: "if", blockType: { kind: "empty" }, then: read("constructor") },
      ...read("name"),
    ]),
  ];
  // The runtime's own error, in a program that never looks at one: it has no prototype to read from.
  return [
    ...payload,
    { op: "object.is", type: errorType.typeIndex },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: bySlot(errorField("message"), errorField("name")),
      else: looksIntoObjects(realm) ? readMember : [...missing],
    },
  ];
}

/** Read a slot of `THROWN_SLOT`. Only objects can report a kind or a message (`readMember`), only a string is a text. */
function kindBody(
  { stringPack, flatten }: NativeStringFlattenReservations,
  readMember: NeutralInstr[],
  flatGlobalIdx: number,
): NeutralInstr[] {
  const { nativeStrTypeIdx, anyStrTypeIdx } = stringPack.layout;
  return [
    ...slotIs(THROWN_SLOT.text),
    { op: "i32.eqz" },
    { op: "if", blockType: { kind: "empty" }, then: readMember },
    ...payload,
    { op: "object.is", type: anyStrTypeIdx },
    { op: "i32.eqz" },
    { op: "if", blockType: { kind: "empty" }, then: [...missing] },
    ...payload,
    { op: "object.as", type: anyStrTypeIdx },
    { op: "call", funcIdx: flatten.handle },
    { op: "global.set", index: flatGlobalIdx },
    { op: "global.get", index: flatGlobalIdx },
    { op: "record.get", type: nativeStrTypeIdx, field: 0 },
  ];
}

/** What a program without a realm has of it. */
const NO_REALM: EmittedNativeRealmSlots = Object.freeze({
  functions: [],
  types: new Set<number>(),
  globals: new Set<number>(),
  sourceObjects: [],
});

/**
 * Share the program's lookup and flattening resources, but never its stdout buffer. (#8759) The readers are the
 * program's also on a library, which has none: their export belongs to the module that runs. A program without a realm
 * throws no object, but a text.
 */
export function reserveExceptionReader(
  tx: PhysicalModuleReservations,
  values: NativeStringValueReservations | undefined,
  realm: NativeRealmReservations | undefined,
  kernel: NativeBuiltinFunctionReservations | undefined,
  exceptionTag: TagReservation | TagImportReservation | undefined,
) {
  const flatten = values?.number?.flatten ?? values?.flatten;
  if (!flatten || !exceptionTag) return;
  const { nativeStrTypeIdx: flatTypeIdx, nativeStrDataTypeIdx: dataTypeIdx } = flatten.stringPack.layout;
  const buf = tx.reserveGlobal(
    "inspection:flat",
    "__exception_name",
    { kind: "ref_null", typeIdx: flatTypeIdx },
    true,
    "program",
  );
  const kind = tx.reserveFunction(
    "inspection:kind",
    KIND,
    {
      params: [{ kind: "externref" }, { kind: "i32" }],
      results: [{ kind: "i32" }],
    },
    "program",
  );
  const chr = tx.reserveFunction(
    "inspection:char",
    CHAR,
    { params: [{ kind: "i32" }], results: [{ kind: "i32" }] },
    "program",
  );
  const functions = [kind, chr];
  return {
    functions,
    /** Answers the exports whose signature holds the thrown value, which only JavaScript reads (#8773). */
    fill(): ReadonlySet<string> {
      const flatGlobalIdx = tx.physicalIndex(buf);
      tx.fillGlobal(buf, [{ op: "object.null", type: flatTypeIdx }]);
      const readMember = realm && kernel ? readObject(tx, realm, kernel) : [...missing];
      tx.fillFunction(kind, { locals: [], body: kindBody(flatten, readMember, flatGlobalIdx) });
      tx.fillFunction(chr, buildStdoutCharDefinition({ flatGlobalIdx, flatTypeIdx, dataTypeIdx }));
      tx.defineExport("inspection:kind-export", KIND, kind);
      tx.defineExport("inspection:char-export", CHAR, chr);
      tx.defineExport("publication:exception", TAG, exceptionTag);
      return new Set([KIND, TAG]);
    },
    complete(slots: EmittedNativeRealmSlots = NO_REALM): EmittedNativeRealmSlots {
      tx.assertCompletedReservation(buf);
      const readers = functions.map((fn) => Object.freeze({ key: fn.key, index: tx.physicalIndex(fn) }));
      return Object.freeze({
        ...slots,
        functions: Object.freeze([...slots.functions, ...readers]),
        globals: new Set([...slots.globals, tx.physicalIndex(buf)]),
        inspection: Object.freeze([
          Object.freeze({ name: KIND, index: tx.physicalIndex(kind) }),
          Object.freeze({ name: CHAR, index: tx.physicalIndex(chr) }),
        ]),
      });
    },
  };
}
