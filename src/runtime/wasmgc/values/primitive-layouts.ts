// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { LocalDef } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, SMALL_INTEGER, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { StructTypeDef } from "../../../wasm/model/module-records.js";
import { asEq, i32Const, localGet } from "./emit-idioms.js";

/** Exact five-field carrier shared by legacy and prepared native values. */
export function buildAnyValueType(): StructTypeDef {
  return {
    kind: "struct",
    name: "AnyValue",
    // A prepared program builds one instance of it: `undefined`.
    role: "undefined",
    fields: [
      { name: "tag", type: { kind: "i32" }, mutable: false },
      { name: "i32val", type: { kind: "i32" }, mutable: false },
      { name: "f64val", type: { kind: "f64" }, mutable: false },
      { name: "refval", type: { kind: "eqref" }, mutable: false },
      { name: "externval", type: { kind: "externref" }, mutable: false },
    ],
  };
}

/** `(externref) -> i32`: whether the value is `undefined`, whose one record `undefinedGlobal` holds. */
export function buildIsUndefinedBody(undefinedGlobal: number): NeutralInstr[] {
  return [...asEq({ op: "local.get", index: 0 }), { op: "global.get", index: undefinedGlobal }, { op: "object.same" }];
}

/**
 * `(externref) -> i32`: whether parameter 0 is a reference of the struct type `typeIdx`. The null probe comes
 * first because `any.convert_extern` of null is null, which `ref.test` already rejects; the shape is shared by the
 * `typeof` predicates of the reference-carried primitives (BigInt, native string).
 */
export function buildExternRefTestBody(typeIdx: number): NeutralInstr[] {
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
    { op: "object.is", type: typeIdx },
  ];
}

/** Canonical non-null undefined: tag 1, zero, NaN, null eq, null extern. */
export function buildUndefinedInitializer(anyTypeIdx: number): NeutralInstr[] {
  return [
    { op: "i32.const", value: 1 }, // tag = 1 (Undefined)
    { op: "i32.const", value: 0 }, // i32val
    { op: "f64.const", value: NaN }, // f64val
    { op: "object.null", type: COMPARABLE_OBJECT }, // refval
    { op: "value.null" }, // externval
    { op: "record.new", type: anyTypeIdx },
  ];
}

export function buildBoxNumberType(): StructTypeDef {
  return {
    kind: "struct",
    name: "__box_number_struct",
    role: "number",
    fields: [{ name: "value", type: { kind: "f64" }, mutable: false }],
  };
}

export function buildBoxBooleanType(): StructTypeDef {
  return {
    kind: "struct",
    name: "__box_boolean_struct",
    role: "boolean",
    fields: [{ name: "value", type: { kind: "i32" }, mutable: false }],
  };
}

/**
 * The carriers a ToBoolean (§7.1.2) ladder can meet. An absent carrier is `undefined`: its value cannot reach
 * the caller, so its arm is not emitted.
 */
export interface ToBooleanLayout {
  /** `$AnyValue`: tag 0 (`null`) and 1 (`undefined`) are falsy, every other wrapped tag truthy (#2106 S1). */
  readonly anyValueTypeIdx: number | undefined;
  /** Prepared reserves AnyValue exclusively for the immutable undefined singleton. */
  readonly undefinedOnly?: true;
  readonly ordinaryObjectTypeIdx?: number | undefined;
  /** Both non-legacy schedules reuse the first conversion to anyref (#4173, #8008). */
  readonly schedule: "legacy" | "tag-first" | "boolean-first";
  readonly boxNumberTypeIdx: number;
  readonly boxBooleanTypeIdx: number;
  readonly bigIntTypeIdx: number | undefined;
  /**
   * (#7732) `$BigIntWide`, the narrow carrier's subtype: always truthy (a canonical wide value is never zero), tested
   * before the narrow arm, which reads only the low 64 bits.
   */
  readonly wideBigIntTypeIdx?: number;
  /** `$AnyString` (the length is field 0): `""` is falsy (#2080). */
  readonly anyStringTypeIdx: number | undefined;
  /** (#9722) `(externref) -> i32`: the object that emulates `undefined`, which is falsy. */
  readonly emulatesUndefinedIdx?: number;
}

/** Ordered comparison rejects both signs of zero and every NaN. */
export function numberTruth(booleanFirst: boolean): NeutralInstr[] {
  return booleanFirst
    ? [{ op: "f64.abs" }, { op: "f64.const", value: 0 }, { op: "f64.gt" }]
    : [
        { op: "local.tee", index: 2 },
        { op: "f64.const", value: 0 },
        { op: "f64.ne" },
        { op: "local.get", index: 2 },
        { op: "local.get", index: 2 },
        { op: "f64.eq" },
        { op: "i32.and" },
      ];
}

export type TruthCarrier = "boolean" | "ordinary" | "i31" | "anyValue";
/** An instruction list consumes the payload in field zero. */
type TruthResult = TruthCarrier | NeutralInstr[] | 1;

/** After a successful type test, only a payload-dependent result needs the saved operand. */
export function truthHit(
  get: NeutralInstr,
  type: number,
  result: TruthResult,
  layout: Pick<ToBooleanLayout, "undefinedOnly">,
): NeutralInstr[] {
  if (result === "ordinary" || result === 1) return [i32Const(1)];
  if (result === "anyValue" && layout.undefinedOnly) return [i32Const(0)];
  const read: NeutralInstr[] = [get, { op: "object.as", type }];
  if (result === "i31") return [...read, { op: "integer.unbox" }, i32Const(0), { op: "i32.ne" }];
  read.push({ op: "record.get", type, field: 0 });
  if (Array.isArray(result)) return [...read, ...result];
  if (result === "anyValue") read.push(i32Const(1), { op: "i32.gt_u" });
  return read;
}

/**
 * `(externref) -> i32` ToBoolean over the native carriers: the null reference (`null`) is falsy, a number is
 * falsy for ±0 and NaN, a Boolean is its payload, and any other non-null reference is truthy. The ordinary
 * pipeline's `__is_truthy` and the Prepared dynamic value's `js.value.to_boolean` are this one body.
 */
export function buildToBooleanDefinition(layout: ToBooleanLayout): { locals: LocalDef[]; body: NeutralInstr[] } {
  const { anyValueTypeIdx, boxNumberTypeIdx, boxBooleanTypeIdx, bigIntTypeIdx, anyStringTypeIdx } = layout;
  const any = () => localGet(1);
  const arm = (type: number, result: TruthResult): NeutralInstr[] => [
    { op: "object.is", type },
    { op: "if", blockType: { kind: "empty" }, then: [...truthHit(any(), type, result, layout), { op: "return" }] },
  ];
  const internalize = (): NeutralInstr[] => [localGet(0), { op: "value.to_object" }, { op: "local.tee", index: 1 }];
  const booleanFirst = layout.schedule === "boolean-first";
  const locals: LocalDef[] = [{ name: "$any_temp", type: { kind: "anyref" } }];
  if (!booleanFirst) locals.push({ name: "$f64_temp", type: { kind: "f64" } });
  const bool = arm(boxBooleanTypeIdx, "boolean");
  const string =
    anyStringTypeIdx === undefined ? [] : [any(), ...arm(anyStringTypeIdx, [i32Const(0), { op: "i32.ne" }])];
  // A non-null Boolean test rejects null as well as every other carrier. A miss
  // continues with the same value, even if a mutable field changed its type.
  const body: NeutralInstr[] = [
    ...(booleanFirst ? [...internalize(), ...bool] : []),
    localGet(0),
    { op: "object.is_null" },
    { op: "if", blockType: { kind: "empty" }, then: [i32Const(0), { op: "return" }] },
  ];
  if (anyValueTypeIdx !== undefined)
    body.push(...(booleanFirst ? [any()] : internalize()), ...arm(anyValueTypeIdx, "anyValue"));
  // An ordinary object may be the realm's falsy HTMLDDA. In that case keep the identity test below.
  if (booleanFirst && layout.ordinaryObjectTypeIdx !== undefined && layout.emulatesUndefinedIdx === undefined)
    body.push(any(), ...arm(layout.ordinaryObjectTypeIdx, "ordinary"));
  if (booleanFirst) body.push(...string);
  const converted = booleanFirst || (layout.schedule === "tag-first" && anyValueTypeIdx !== undefined);
  body.push(
    ...(converted ? [any()] : internalize()),
    // (#3673) An i31 small int cannot be NaN.
    ...arm(SMALL_INTEGER, "i31"),
    any(),
    ...arm(boxNumberTypeIdx, numberTruth(booleanFirst)),
  );
  if (!booleanFirst) body.push(any(), ...bool);
  if (layout.wideBigIntTypeIdx !== undefined) body.push(any(), ...arm(layout.wideBigIntTypeIdx, 1));
  if (bigIntTypeIdx !== undefined) body.push(any(), ...arm(bigIntTypeIdx, [{ op: "i64.eqz" }, { op: "i32.eqz" }]));
  if (!booleanFirst) body.push(...string);
  if (layout.emulatesUndefinedIdx === undefined) body.push(i32Const(1));
  else body.push(localGet(0), { op: "call", funcIdx: layout.emulatesUndefinedIdx }, { op: "i32.eqz" });
  return { locals, body };
}
