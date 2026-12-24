// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8959) The one conversion of a decimal to a double: `fromSpan` answers every decimal from its text
 * (`decimal-to-binary64.ts`), which is all `JSON.parse` calls. For StringToNumber and `parseFloat`, `fast` answers nearly
 * every one first (`decimal-fast-binary64.ts`).
 */
import {
  buildDecimalFastDefinition,
  buildDecimalPowersArrayType,
  buildDecimalPowersInitializer,
  buildMultiplyHighDefinition,
  scaleCorrectlyRounded,
} from "../../../runtime/wasmgc/values/decimal-fast-binary64.js";
import {
  decimalCompare,
  decimalFromSpan,
  decimalMulAdd,
  decimalRounded,
  decimalSubtract,
} from "../../../runtime/wasmgc/values/decimal-to-binary64.js";
import type {
  NativeDeclaredValType,
  NativeResourceRecipe,
  NativeStringValueDeclaration,
} from "../../../runtime/wasmgc/values/native-resource-declaration-types.js";
import type {
  FunctionReservation,
  GlobalReservation,
  PhysicalModuleReservations,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";
import {
  executeNativeResourceRecipe,
  freezeNativeResourceRecipe,
  nativeScalarTypeDeclaration,
  requireNativeDeclaredReservation,
} from "./native-resource-declarations.js";
import { type NativeStringLiteralTypeReservations, nativeStringTypeKeys } from "./native-string-literals.js";

type DecimalFunction = "mulAdd" | "compare" | "subtract" | "rounded" | "fromSpan" | "multiplyHigh" | "fast";
export interface NativeDecimalReservations {
  readonly types: { readonly limbs: TypeReservation; readonly powers: TypeReservation };
  readonly powers: GlobalReservation;
  readonly functions: Readonly<Record<DecimalFunction, FunctionReservation>>;
}

const key = (role: string): string => "physical:decimal:" + role;

/** The conversion's resources, for the flat strings of the type pack `stringKey`. */
export function declareNativeDecimalResources(stringKey: string): NativeResourceRecipe {
  const I32: NativeDeclaredValType = { kind: "i32" };
  const I64: NativeDeclaredValType = { kind: "i64" };
  const F64: NativeDeclaredValType = { kind: "f64" };
  const ref = (typeKey: string): NativeDeclaredValType => ({ kind: "ref", typeKey });
  const magnitude = ref(key("limbs"));
  const fn = (
    role: DecimalFunction,
    name: string,
    params: NativeDeclaredValType[],
    results: NativeDeclaredValType[],
  ): NativeStringValueDeclaration => ({
    key: key(role),
    role: ["decimal", role],
    space: "function",
    name: "__decimal_" + name,
    signature: { params, results },
  });
  const declarations: NativeStringValueDeclaration[] = [
    {
      key: key("limbs"),
      role: ["decimal", "limbs"],
      space: "type",
      shape: { kind: "array", name: "$DecimalMagnitude", element: I32, mutable: true },
    },
    {
      key: key("powers"),
      role: ["decimal", "powers"],
      space: "type",
      shape: nativeScalarTypeDeclaration(buildDecimalPowersArrayType()),
    },
    {
      key: key("powers-table"),
      role: ["decimal", "powers-table"],
      space: "global",
      name: "__decimal_powers",
      valueType: ref(key("powers")),
      mutable: false,
    },
    fn("mulAdd", "mul_add", [magnitude, I32, I32], []),
    fn("compare", "compare", [magnitude, magnitude], [I32]),
    fn("subtract", "subtract", [magnitude, magnitude], []),
    fn("rounded", "rounded", [magnitude, magnitude, I32], [I64]),
    fn("fromSpan", "from_span", [ref(nativeStringTypeKeys(stringKey).data), I32, I32], [F64]),
    fn("multiplyHigh", "multiply_high", [I64, I64], [I64]),
    fn("fast", "fast", [I64, I32], [F64]),
  ];
  return freezeNativeResourceRecipe({
    declarations,
    reservationSteps: declarations.map((row) => ({
      phase: "resources" as const,
      kind: "reserve" as const,
      resourceKey: row.key,
    })),
  });
}

export function reserveNativeDecimal(
  tx: PhysicalModuleReservations,
  strings: NativeStringLiteralTypeReservations,
): NativeDecimalReservations {
  const records = executeNativeResourceRecipe(
    tx,
    declareNativeDecimalResources(strings.key),
    new Map(strings.types.map((token) => [token.key, token])),
  );
  const fn = (role: DecimalFunction) => requireNativeDeclaredReservation(records, key(role), "function");
  return Object.freeze({
    types: Object.freeze({
      limbs: requireNativeDeclaredReservation(records, key("limbs"), "type"),
      powers: requireNativeDeclaredReservation(records, key("powers"), "type"),
    }),
    powers: requireNativeDeclaredReservation(records, key("powers-table"), "global"),
    functions: Object.freeze({
      mulAdd: fn("mulAdd"),
      compare: fn("compare"),
      subtract: fn("subtract"),
      rounded: fn("rounded"),
      fromSpan: fn("fromSpan"),
      multiplyHigh: fn("multiplyHigh"),
      fast: fn("fast"),
    }),
  });
}

export function fillNativeDecimal(
  tx: PhysicalModuleReservations,
  { types, powers, functions }: NativeDecimalReservations,
  characters: number,
): void {
  const limbs = types.limbs.typeIndex;
  const bindings = {
    limbs,
    chars: characters,
    mulAdd: functions.mulAdd.handle,
    compare: functions.compare.handle,
    subtract: functions.subtract.handle,
    rounded: functions.rounded.handle,
  };
  tx.fillGlobal(powers, buildDecimalPowersInitializer(types.powers.typeIndex));
  tx.fillFunction(functions.mulAdd, decimalMulAdd(limbs));
  tx.fillFunction(functions.compare, decimalCompare(limbs));
  tx.fillFunction(functions.subtract, decimalSubtract(limbs));
  tx.fillFunction(functions.rounded, decimalRounded(bindings));
  tx.fillFunction(functions.fromSpan, decimalFromSpan(bindings));
  tx.fillFunction(functions.multiplyHigh, buildMultiplyHighDefinition());
  tx.fillFunction(
    functions.fast,
    buildDecimalFastDefinition({
      powersType: types.powers.typeIndex,
      powersGlobal: tx.physicalIndex(powers),
      multiplyHigh: functions.multiplyHigh.handle,
    }),
  );
}

/** The conversion as the scale of a scanned decimal. */
export const decimalScale = ({ functions }: NativeDecimalReservations) =>
  scaleCorrectlyRounded({ fast: functions.fast.handle, fromSpan: functions.fromSpan.handle });

/** Every resource of the conversion. */
export const nativeDecimalReservations = ({ types, powers, functions }: NativeDecimalReservations) =>
  [...Object.values(types), powers, ...Object.values(functions)] as const;
