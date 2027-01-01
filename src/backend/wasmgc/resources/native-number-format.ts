// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type {
  PhysicalModuleReservations,
  TypeReservation,
  GlobalReservation,
  FunctionReservation,
} from "../../../wasm/physical/module-reservations.js";
import type {
  NativeResourceRecipe,
  NativeDeclaredValType,
  NativeDeclaredSignature,
  NativeStringValueDeclaration,
  NativeStringValueReservationStep,
} from "../../../runtime/wasmgc/values/native-resource-declaration-types.js";
import {
  numberFormatSignatures,
  buildNumberFormatFinalizeBody,
  buildNumberFormatToStringBody,
  buildNumberFormatNativeAdapterBody,
} from "../../../runtime/wasmgc/values/number-format-bodies.js";
import { LONGEST_NUMBER_TEXT } from "../../../runtime/wasmgc/values/number-ryu-to-buffer.js";
import {
  buildNumberFormatNewBody,
  buildNumberFormatGetBody,
  buildNumberFormatSetBody,
  buildNumberFormatFinBody,
  buildNumberFormatRadixThunkBody,
} from "../../../runtime/wasmgc/values/number-format-radix-bodies.js";
import {
  buildIndexTextDefinition,
  KEPT_INDEX_TEXTS,
  KEPT_INDEX_TEXT_COUNT,
} from "../../../runtime/wasmgc/values/string-index-key-body.js";
import {
  nativeStringTypeKeys,
  nativeStringLiteralReservationInventory,
  requireCompletedNativeStringLiterals,
  type NativeStringLiteralReservations,
} from "./native-string-literals.js";
import {
  declareNativeRyuResources,
  reserveNativeRyuResources,
  requireNativeRyuReservations,
  fillNativeRyuResources,
  requireCompletedNativeRyu,
  type NativeRyuReservations,
} from "./native-number-ryu.js";
import {
  executeNativeResourceRecipe,
  freezeNativeResourceRecipe,
  requireNativeDeclaredReservation,
} from "./native-resource-declarations.js";

export interface NativeNumberFormatResourceInput {
  readonly key: string;
  readonly stringKey: string;
  readonly integerBeforeScratch: boolean;
}
export type NativeNumberFormatFunctionRole =
  | "finalize"
  | "new"
  | "get"
  | "set"
  | "fin"
  | "radix-body"
  | "radix-thunk"
  | "to-string"
  | "index-text"
  | "native-to-string";
export interface NativeNumberFormatReservations {
  readonly strings: NativeStringLiteralReservations;
  readonly ryu: NativeRyuReservations;
  readonly functions: Readonly<Record<NativeNumberFormatFunctionRole, FunctionReservation>>;
  /** The texts of small whole numbers, kept once asked for. */
  readonly indexTexts: { readonly type: TypeReservation; readonly global: GlobalReservation };
  /** Where the text of a number is made, before it is copied into a string. */
  readonly buffer: GlobalReservation;
}
export type NativeNumberFormatResourceRow =
  | { readonly key: string; readonly space: "type"; readonly reservation: TypeReservation }
  | { readonly key: string; readonly space: "global"; readonly reservation: GlobalReservation }
  | { readonly key: string; readonly space: "function"; readonly reservation: FunctionReservation };

function fail(detail: string): never {
  throw new Error("native number format: " + detail);
}
function validateInput(input: NativeNumberFormatResourceInput): void {
  if (
    !input ||
    typeof input.key !== "string" ||
    !input.key ||
    typeof input.stringKey !== "string" ||
    !input.stringKey ||
    typeof input.integerBeforeScratch !== "boolean"
  )
    fail("invalid resource input");
}
const indexTextKeys = (key: string) => ({ type: `${key}:index-texts-type`, global: `${key}:index-texts` });
const bufferKey = (key: string) => `${key}:buffer`;
function recipes(input: NativeNumberFormatResourceInput) {
  validateInput(input);
  const keys = nativeStringTypeKeys(input.stringKey);
  const signatures = numberFormatSignatures<NativeDeclaredValType>({
    data: { kind: "ref", typeKey: keys.data },
    nullableData: { kind: "ref_null", typeKey: keys.data },
    anyString: { kind: "ref", typeKey: keys.any },
  });
  const row = (
    role: NativeNumberFormatFunctionRole,
    name: string,
    signature: NativeDeclaredSignature,
  ): NativeStringValueDeclaration => ({
    key: `${input.key}:${role}`,
    role: ["number-format", role],
    space: "function",
    name,
    signature,
  });
  const prelude = [
    row("finalize", "__num_fmt_finalize", signatures.finalize),
    row("new", "__nfd_new", signatures.new),
    row("get", "__nfd_get", signatures.get),
    row("set", "__nfd_set", signatures.set),
    row("fin", "__nfd_fin", signatures.fin),
    row("radix-body", "__sh_num_toString_radix", signatures.radixBody),
    row("radix-thunk", "number_toString_radix", signatures.radixThunk),
  ];
  const texts = indexTextKeys(input.key);
  const textCache: NativeStringValueDeclaration[] = [
    {
      key: texts.type,
      role: ["number-format", "index-texts-type"],
      space: "type",
      shape: {
        kind: "array",
        name: "IndexTexts",
        role: "cache",
        element: { kind: "ref_null", typeKey: keys.flat },
        mutable: true,
      },
    },
    {
      key: texts.global,
      role: ["number-format", "index-texts"],
      space: "global",
      name: KEPT_INDEX_TEXTS.answers,
      valueType: { kind: "ref", typeKey: texts.type },
      mutable: false,
    },
    {
      key: bufferKey(input.key),
      role: ["number-format", "buffer"],
      space: "global",
      name: "__number_text_buffer",
      valueType: { kind: "ref", typeKey: keys.data },
      mutable: false,
    },
  ];
  const suffix = [
    row("to-string", "number_toString", signatures.toString),
    ...textCache,
    row("index-text", "__index_text", signatures.indexText),
    row("native-to-string", "__ir_number_toString_native", signatures.nativeToString),
  ];
  const make = (declarations: NativeStringValueDeclaration[]): NativeResourceRecipe => {
    const reservationSteps: NativeStringValueReservationStep[] = [];
    for (const declaration of declarations) {
      const role = declaration.role[1];
      // Legacy emitFunc explicitly names first signature misses; the following
      // function reservation performs the original cache-hit intern operation.
      if (
        declaration.space === "function" &&
        (role === "new" || role === "get" || role === "set" || role === "fin" || role === "radix-thunk")
      )
        reservationSteps.push({
          phase: "resources",
          kind: "intern-signature",
          signature: declaration.signature,
          name: `${declaration.name}_type`,
        });
      reservationSteps.push({ phase: "resources", kind: "reserve", resourceKey: declaration.key });
    }
    return freezeNativeResourceRecipe({ declarations, reservationSteps });
  };
  return {
    prelude: make(prelude),
    ryu: declareNativeRyuResources(`${input.key}:ryu`, input.stringKey),
    suffix: make(suffix),
  };
}
export function declareNativeNumberFormatResources(input: NativeNumberFormatResourceInput): NativeResourceRecipe {
  const parts = recipes(input);
  return freezeNativeResourceRecipe({
    declarations: [...parts.prelude.declarations, ...parts.ryu.declarations, ...parts.suffix.declarations],
    reservationSteps: [
      ...parts.prelude.reservationSteps,
      ...parts.ryu.reservationSteps,
      ...parts.suffix.reservationSteps,
    ],
  });
}
interface Owner {
  readonly tx: PhysicalModuleReservations;
  readonly input: NativeNumberFormatResourceInput;
  readonly strings: NativeStringLiteralReservations;
  readonly ryu: NativeRyuReservations;
  readonly functions: NativeNumberFormatReservations["functions"];
  readonly inventory: readonly NativeNumberFormatResourceRow[];
  filled: boolean;
  fillStarted: boolean;
}
/** The key every formatter is reserved under; a program has at most one. */
export const NUMBER_FORMAT_KEY = "native-number-format:v1";

/** (#9239) The functions that turn a number into text: a string, or units in a buffer (`number-ryu-to-buffer.ts`). */
export interface NumberTextFunctions {
  readonly toString: FunctionReservation;
  readonly toBuffer: FunctionReservation;
}
/** Those of the program, or of the library it is built on. */
export function numberTextFunctions(
  tx: PhysicalModuleReservations,
  formatter: NativeNumberFormatReservations | undefined,
): NumberTextFunctions | undefined {
  if (formatter) return { toString: formatter.functions["native-to-string"], toBuffer: formatter.ryu.toBuffer };
  const inLibrary = (name: string) => tx.libraryFunctions().find(({ key }) => key === `${NUMBER_FORMAT_KEY}:${name}`);
  const [text, toBuffer] = [inLibrary("native-to-string"), inLibrary("ryu:to-buffer")];
  return text && toBuffer && { toString: text, toBuffer };
}

const owners = new WeakMap<NativeNumberFormatReservations, Owner>();
function ownerFor(tx: PhysicalModuleReservations, pack: NativeNumberFormatReservations): Owner {
  const owner = owners.get(pack);
  if (
    !owner ||
    owner.tx !== tx ||
    owner.strings !== pack.strings ||
    owner.ryu !== pack.ryu ||
    owner.functions !== pack.functions
  )
    fail("foreign or substituted resource owner");
  const { typePack } = nativeStringLiteralReservationInventory(tx, owner.strings);
  if (typePack.key !== owner.input.stringKey) fail("changed string key");
  requireNativeRyuReservations(tx, owner.ryu, `${owner.input.key}:ryu`, owner.strings);
  for (const row of owner.inventory) {
    if (tx.state === "reserving") {
      if (row.space === "type") tx.assertTypeReservation(row.reservation);
    } else tx.physicalIndex(row.reservation);
  }
  return owner;
}
export function requireNativeNumberFormatReservations(
  tx: PhysicalModuleReservations,
  pack: NativeNumberFormatReservations,
  input: NativeNumberFormatResourceInput,
  strings: NativeStringLiteralReservations,
): void {
  validateInput(input);
  const owner = ownerFor(tx, pack);
  if (
    strings !== owner.strings ||
    input.key !== owner.input.key ||
    input.stringKey !== owner.input.stringKey ||
    input.integerBeforeScratch !== owner.input.integerBeforeScratch
  )
    fail("changed resource input");
}
export function reserveNativeNumberFormatResources(
  tx: PhysicalModuleReservations,
  input: NativeNumberFormatResourceInput,
  strings: NativeStringLiteralReservations,
): NativeNumberFormatReservations {
  validateInput(input);
  if (tx.state !== "reserving") fail("invalid reservation phase");
  const { typePack } = nativeStringLiteralReservationInventory(tx, strings);
  if (typePack.key !== input.stringKey) fail("foreign string key");
  const parts = recipes(input);
  const types = new Map(typePack.types.map((token) => [token.key, token]));
  const prelude = executeNativeResourceRecipe(tx, parts.prelude, types);
  const ryu = reserveNativeRyuResources(tx, `${input.key}:ryu`, strings);
  const suffix = executeNativeResourceRecipe(tx, parts.suffix, types);
  const get = (role: NativeNumberFormatFunctionRole) =>
    requireNativeDeclaredReservation(
      prelude.has(`${input.key}:${role}`) ? prelude : suffix,
      `${input.key}:${role}`,
      "function",
    );
  const functions = Object.freeze({
    finalize: get("finalize"),
    new: get("new"),
    get: get("get"),
    set: get("set"),
    fin: get("fin"),
    "radix-body": get("radix-body"),
    "radix-thunk": get("radix-thunk"),
    "to-string": get("to-string"),
    "index-text": get("index-text"),
    "native-to-string": get("native-to-string"),
  });
  const textKeys = indexTextKeys(input.key);
  const indexTexts = Object.freeze({
    type: requireNativeDeclaredReservation(suffix, textKeys.type, "type"),
    global: requireNativeDeclaredReservation(suffix, textKeys.global, "global"),
  });
  const buffer = requireNativeDeclaredReservation(suffix, bufferKey(input.key), "global");
  const functionRow = (token: FunctionReservation): NativeNumberFormatResourceRow =>
    Object.freeze({ key: token.key, space: "function", reservation: token });
  const inventory: readonly NativeNumberFormatResourceRow[] = Object.freeze([
    ...[
      functions.finalize,
      functions.new,
      functions.get,
      functions.set,
      functions.fin,
      functions["radix-body"],
      functions["radix-thunk"],
    ].map(functionRow),
    functionRow(ryu.mulShift),
    Object.freeze({ key: ryu.tableType.key, space: "type" as const, reservation: ryu.tableType }),
    Object.freeze({ key: ryu.inverse.key, space: "global" as const, reservation: ryu.inverse }),
    Object.freeze({ key: ryu.powers.key, space: "global" as const, reservation: ryu.powers }),
    functionRow(ryu.digits),
    functionRow(ryu.toBuffer),
    functionRow(functions["to-string"]),
    Object.freeze({ key: textKeys.type, space: "type" as const, reservation: indexTexts.type }),
    Object.freeze({ key: textKeys.global, space: "global" as const, reservation: indexTexts.global }),
    Object.freeze({ key: buffer.key, space: "global" as const, reservation: buffer }),
    functionRow(functions["index-text"]),
    functionRow(functions["native-to-string"]),
  ]);
  const pack = Object.freeze({ strings, ryu, functions, indexTexts, buffer });
  owners.set(pack, {
    tx,
    input: Object.freeze({ ...input }),
    strings,
    ryu,
    functions,
    inventory,
    filled: false,
    fillStarted: false,
  });
  return pack;
}
export function nativeNumberFormatReservationInventory(
  tx: PhysicalModuleReservations,
  pack: NativeNumberFormatReservations,
): readonly NativeNumberFormatResourceRow[] {
  return ownerFor(tx, pack).inventory;
}
export function fillNativeNumberFormatResources(
  tx: PhysicalModuleReservations,
  pack: NativeNumberFormatReservations,
): void {
  const owner = ownerFor(tx, pack);
  if (owner.fillStarted || tx.state !== "filling") fail("duplicate fill or invalid fill phase");
  requireCompletedNativeStringLiterals(tx, owner.strings);
  owner.fillStarted = true;
  const layout = owner.strings.layout;
  const types = {
    dataTypeIdx: layout.nativeStrDataTypeIdx,
    nativeStringTypeIdx: layout.nativeStrTypeIdx,
    anyStringTypeIdx: layout.anyStrTypeIdx,
  };
  const functions = owner.functions;
  tx.fillFunction(functions.finalize, buildNumberFormatFinalizeBody(types));
  tx.fillFunction(functions.new, buildNumberFormatNewBody(types));
  tx.fillFunction(functions.get, buildNumberFormatGetBody(types));
  tx.fillFunction(functions.set, buildNumberFormatSetBody(types));
  tx.fillFunction(functions.fin, buildNumberFormatFinBody(types));
  // The prepared D1 lowerer owns radix-body. Never install a placeholder here.
  tx.fillFunction(functions["radix-thunk"], buildNumberFormatRadixThunkBody(functions["radix-body"].handle));
  fillNativeRyuResources(tx, owner.ryu);
  tx.fillFunction(
    functions["to-string"],
    buildNumberFormatToStringBody({
      types,
      finalize: functions.finalize.handle,
      radix: functions["radix-thunk"].handle,
      ryuToBuffer: owner.ryu.toBuffer.handle,
      buffer: tx.physicalIndex(pack.buffer),
      integerBeforeScratch: owner.input.integerBeforeScratch,
    }),
  );
  tx.fillGlobal(pack.buffer, [
    { op: "i32.const", value: LONGEST_NUMBER_TEXT },
    { op: "sequence.new_default", type: types.dataTypeIdx },
  ]);
  const textsType = tx.physicalIndex(pack.indexTexts.type);
  tx.fillGlobal(pack.indexTexts.global, [
    { op: "i32.const", value: KEPT_INDEX_TEXT_COUNT },
    { op: "sequence.new_default", type: textsType },
  ]);
  tx.fillFunction(
    functions["index-text"],
    buildIndexTextDefinition(
      { nativeStrTypeIdx: types.nativeStringTypeIdx, nativeStrDataTypeIdx: types.dataTypeIdx },
      { arrayType: textsType, global: tx.physicalIndex(pack.indexTexts.global) },
    ),
  );
  tx.fillFunction(
    functions["native-to-string"],
    buildNumberFormatNativeAdapterBody({
      toString: functions["to-string"].handle,
      indexText: functions["index-text"].handle,
      anyStringTypeIdx: types.anyStringTypeIdx,
    }),
  );
  owner.filled = true;
}
export function requireCompletedNativeNumberFormat(
  tx: PhysicalModuleReservations,
  pack: NativeNumberFormatReservations,
): void {
  const owner = ownerFor(tx, pack);
  if (tx.state !== "sealed" || !owner.filled) fail("missing sealed canonical completion");
  requireCompletedNativeStringLiterals(tx, owner.strings);
  requireCompletedNativeRyu(tx, owner.ryu, owner.strings);
}
