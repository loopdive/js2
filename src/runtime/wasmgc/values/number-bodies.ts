// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { UNDEF_F64_BITS } from "../../../shared/contracts/f64-value-markers.js";
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import { type NeutralInstr, SMALL_INTEGER } from "../../../wasm/model/neutral-instructions.js";

/** Selected conversion arm; omission is never a request to drop native strings. */
export type NativeNumberStringConversion =
  | { readonly kind: "native-string"; readonly anyStringTypeIdx: number; readonly toNumber: FuncHandle }
  | { readonly kind: "absent"; readonly evidence: "selected-primitive-only" };

/** Parameter 0 is f64; local 1 is the integer it may be. */
export function buildBoxNumberLocals(): LocalDef[] {
  return [{ name: "$i31_temp", type: { kind: "i32" } }];
}

/** 2^52 + 2^51. Added to an f64 within an i32, it leaves that rounded to an integer in the low 32 bits of the sum. */
const LOW_BITS_HOLD_INTEGER = 0x18000000000000;

/**
 * 3. `__box_number`(f64) -> externref. (#3673) An integer from -2^30 to 2^30 - 1 is an unboxed `(ref i31)`, without an
 * allocation; every consumer that tells boxed Numbers apart has an arm for it. Any other Number is a record.
 * The integer's f64 is compared with the operand by its bits, so -0, whose sign an i31 cannot hold, NaN and every
 * fraction fail the one comparison. (#10054) The addition takes the place of `i32.trunc_sat_f64_s`, whose handling of
 * operands outside an i32 cost up to a fifth of a loop that stores Numbers.
 * The marker of an `undefined` that crossed an f64 becomes `undefined` again, so no record holds it.
 */
export function buildBoxNumberBody(boxNumStructIdx: number, undefinedGlobal: number): NeutralInstr[] {
  return [
    { op: "local.get", index: 0 },
    { op: "f64.const", value: LOW_BITS_HOLD_INTEGER },
    { op: "f64.add" },
    { op: "i64.reinterpret_f64" },
    { op: "i32.wrap_i64" },
    { op: "local.tee", index: 1 },
    { op: "f64.convert_i32_s" },
    { op: "i64.reinterpret_f64" },
    { op: "local.get", index: 0 },
    { op: "i64.reinterpret_f64" },
    { op: "i64.eq" },
    { op: "local.get", index: 1 },
    { op: "i32.const", value: 0x40000000 },
    { op: "i32.add" },
    { op: "i32.const", value: -0x80000000 },
    { op: "i32.lt_u" }, // fits signed 31 bits
    { op: "i32.and" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "externref" } },
      then: [{ op: "local.get", index: 1 }, { op: "integer.box" }, { op: "value.from_object" }],
      else: [
        { op: "local.get", index: 0 },
        { op: "i64.reinterpret_f64" },
        { op: "i64.const", value: UNDEF_F64_BITS },
        { op: "i64.eq" },
        {
          op: "if",
          blockType: { kind: "val", type: { kind: "externref" } },
          then: [{ op: "global.get", index: undefinedGlobal }, { op: "value.from_object" }],
          else: [
            { op: "local.get", index: 0 },
            { op: "record.new", type: boxNumStructIdx },
            { op: "value.from_object" },
          ],
        },
      ],
    },
  ];
}

export function buildUnboxNumberLocals(): LocalDef[] {
  return [{ name: "$any_temp", type: { kind: "anyref" } }];
}

/**
 * Returns the Number of the value that `loadAny` pushes as an `anyref` where it is one of a Number's two carriers, the
 * small integer (#3673) and the boxed double. Other values fall through. Projection returns a hit flag before the
 * payload. A "quiet" read answers no signaling NaN.
 */
export function returnNumberCarriers(
  boxNumStructIdx: number,
  loadAny: () => NeutralInstr[],
  result: "number" | "projection" | "quiet" = "number",
): NeutralInstr[] {
  const hit: NeutralInstr[] = result === "projection" ? [{ op: "i32.const", value: 1 }] : [];
  const ifHeld = (type: number, read: NeutralInstr[]): NeutralInstr[] => [
    ...loadAny(),
    { op: "object.is", type },
    { op: "if", blockType: { kind: "empty" }, then: [...hit, ...read, { op: "return" }] },
  ];
  const payload = (type: number): NeutralInstr[] => [...loadAny(), { op: "object.as", type }];
  const integer: NeutralInstr[] = [...payload(SMALL_INTEGER), { op: "integer.unbox" }, { op: "f64.convert_i32_s" }];
  const double: NeutralInstr[] = [...payload(boxNumStructIdx), { op: "record.get", type: boxNumStructIdx, field: 0 }];
  if (result === "quiet") double.push({ op: "f64.const", value: -0 }, { op: "f64.add" });
  return [...ifHeld(SMALL_INTEGER, integer), ...ifHeld(boxNumStructIdx, double)];
}

/** Returns `null`'s 0, and leaves any other value in local 1 as an `anyref`. */
function returnNullElseSetAny(): NeutralInstr[] {
  return [
    // if (ref.is_null param) return 0   // Number(null) === 0
    { op: "local.get", index: 0 },
    { op: "object.is_null" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [{ op: "f64.const", value: 0 }, { op: "return" }],
    },
    // any = any.convert_extern(param)
    { op: "local.get", index: 0 },
    { op: "value.to_object" },
    { op: "local.set", index: 1 },
  ];
}

/** The Number of the value in local 1 that is neither `null` nor a Number. */
function otherValueToNumber(boxBoolStructIdx: number, strings: NativeNumberStringConversion): NeutralInstr[] {
  if (!strings || (strings.kind !== "native-string" && strings.kind !== "absent"))
    throw new Error("native number bodies: missing explicit string conversion");
  if (strings.kind === "absent" && strings.evidence !== "selected-primitive-only")
    throw new Error("native number bodies: missing string absence evidence");
  if (
    strings.kind === "native-string" &&
    (!Number.isInteger(strings.anyStringTypeIdx) ||
      strings.anyStringTypeIdx < 0 ||
      !Number.isInteger(strings.toNumber) ||
      strings.toNumber < 0)
  )
    throw new Error("native number bodies: unresolved string conversion binding");
  return [
    // #1910 R3 — a boxed boolean (the [[BooleanData]] slot of a
    // `new Boolean(x)` wrapper, recovered by `__to_primitive`) coerces per
    // §7.1.4 ToNumber(true)=1, ToNumber(false)=0. Without this arm a boxed
    // boolean fell through to the opaque-ref NaN fallback, so
    // `Number(new Boolean(true))` returned NaN instead of 1.
    { op: "local.get", index: 1 },
    { op: "object.is", type: boxBoolStructIdx },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: 1 },
        { op: "object.as", type: boxBoolStructIdx },
        { op: "record.get", type: boxBoolStructIdx, field: 0 },
        { op: "f64.convert_i32_s" },
        { op: "return" },
      ],
    },
    ...(strings.kind === "native-string"
      ? ([
          // StringToNumber (§7.1.4.1): object ToPrimitive can yield a native
          // string; parse it with the existing pure-Wasm scanner before the
          // opaque-ref NaN fallback.
          { op: "local.get", index: 1 },
          { op: "object.is", type: strings.anyStringTypeIdx },
          {
            op: "if",
            blockType: { kind: "empty" },
            then: [{ op: "local.get", index: 0 }, { op: "call", funcIdx: strings.toNumber }, { op: "return" }],
          },
        ] satisfies NeutralInstr[])
      : []),
    // not a recognized boxed number → NaN (matches Number(opaque))
    { op: "f64.const", value: NaN },
  ];
}

/**
 * (#8515) `__unbox_number` of the Prepared path: a Number's two carriers here, any other value through `rest`
 * ({@link buildUnboxOtherValueBody}). An engine inlines a callee only while the caller's size allows it, so the
 * unboxer a hot loop calls holds nothing but what a Number needs.
 */
export function buildUnboxNumberCarriersBody(boxNumStructIdx: number, rest: FuncHandle): NeutralInstr[] {
  return [
    ...returnNumberCarriers(boxNumStructIdx, () => [{ op: "local.get", index: 0 }, { op: "value.to_object" }]),
    { op: "local.get", index: 0 },
    { op: "call", funcIdx: rest },
  ];
}

/** (#8515) `__unbox_number_rest`: ToNumber of a value that is no Number. */
export function buildUnboxOtherValueBody(
  boxBoolStructIdx: number,
  strings: NativeNumberStringConversion,
): NeutralInstr[] {
  return [...returnNullElseSetAny(), ...otherValueToNumber(boxBoolStructIdx, strings)];
}

// 8. __typeof_number(externref) -> i32 — `ref.test $box_number_struct`.
export function buildTypeofNumberBody(boxNumStructIdx: number): NeutralInstr[] {
  return [
    { op: "local.get", index: 0 },
    { op: "object.is_null" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [{ op: "i32.const", value: 0 }, { op: "return" }],
    },
    { op: "local.get", index: 0 },
    { op: "value.to_object" },
    { op: "object.is", type: boxNumStructIdx },
    // (#3673) …or an i31-boxed small int.
    { op: "local.get", index: 0 },
    { op: "value.to_object" },
    { op: "object.is", type: SMALL_INTEGER },
    { op: "i32.or" },
  ];
}
