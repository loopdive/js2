// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle, TypeHandle } from "../../../wasm/model/instructions.js";
import {
  COMPARABLE_OBJECT,
  SMALL_INTEGER,
  type NeutralInstr,
  type PlainInstr,
} from "../../../wasm/model/neutral-instructions.js";

/** Actual dependencies of the complete existing SameValue dispatch. No provider is inferred from a signature. */
export type ObjectSameValueResources = PrimitiveEqualityResources & (BigIntEqualityArm | NoBigIntEqualityArm);
interface PrimitiveEqualityResources {
  readonly typeofNumIdx: FuncHandle;
  readonly typeofBoolIdx: FuncHandle;
  readonly unboxNumIdx: FuncHandle;
  readonly unboxBoolIdx: FuncHandle;
  /**
   * (#7354 D1) The number rule of the native carriers, whose families are disjoint: SameValue's (equal bit patterns,
   * every NaN equal), or IsStrictlyEqual's Number::equal (`f64.eq`: `NaN !== NaN`, `+0 === -0`).
   */
  readonly numberEquality: "same-value" | "number-equal";
  /** The issued native Number boxing uses i31 for exact signed integers. */
  readonly i31NumberEquality?: true;
  /** Reserved native JS object roots, including their declared subtypes. */
  readonly identityCarriers?: { readonly ordinary: TypeHandle; readonly closure: TypeHandle };
  /** Only the native AnyString provider checks lengths before it needs flat storage. */
  readonly stringInputs?: "any";
  readonly anyStrTypeIdx: TypeHandle;
  readonly strFlattenIdx: FuncHandle | undefined;
  readonly strEqualsIdx: FuncHandle | undefined;
}
interface BigIntEqualityArm {
  readonly typeofBigIdx: FuncHandle;
  /** The legacy-i64 case exists only to preserve explicitly selected historical recipes. */
  readonly bigint:
    | { readonly kind: "carrier"; readonly equalIdx: FuncHandle }
    | { readonly kind: "legacy-i64"; readonly toBigIdx: FuncHandle };
}
/** (#7354 D1) A comparison no BigInt can reach (the Prepared dynamic value admits none) has no BigInt arm. */
interface NoBigIntEqualityArm {
  readonly typeofBigIdx?: undefined;
  readonly bigint?: undefined;
}

/** Preserve the donor's complete primitive dispatch, including its exact numeric bit comparison. */
export function buildObjectSameValueBody(resources: ObjectSameValueResources): NeutralInstr[] {
  const { typeofNumIdx, typeofBoolIdx, unboxNumIdx, unboxBoolIdx, anyStrTypeIdx, strFlattenIdx, strEqualsIdx } =
    resources;

  // params: a=0, b=1 ; locals: aa=2 (anyref), ba=3 (anyref)
  const get = (index: number): PlainInstr => ({ op: "local.get", index });
  const callValue = (index: number, tagIdx: FuncHandle): NeutralInstr[] => [
    get(index),
    { op: "call", funcIdx: tagIdx },
  ];
  const testRef = (index: number, typeIdx: TypeHandle): NeutralInstr[] => [
    get(index),
    { op: "object.is", type: typeIdx },
  ];
  const constant = (value: number): PlainInstr => ({ op: "i32.const", value });
  const choose = (then: NeutralInstr[], alternate: NeutralInstr[]): NeutralInstr => ({
    op: "if",
    blockType: { kind: "val", type: { kind: "i32" } },
    then,
    else: alternate,
  });
  // The native comparator accepts ropes and slices. Check their UTF-16 lengths
  // before requesting the content comparison. Other providers need flat inputs.
  const compareStrings: NeutralInstr[] | undefined =
    (resources.stringInputs === "any" || strFlattenIdx !== undefined) &&
    strEqualsIdx !== undefined &&
    anyStrTypeIdx >= 0
      ? [
          get(2),
          { op: "object.as", type: anyStrTypeIdx },
          ...(resources.stringInputs === "any" || strFlattenIdx === undefined
            ? []
            : [{ op: "call", funcIdx: strFlattenIdx } as const]),
          get(3),
          { op: "object.as", type: anyStrTypeIdx },
          ...(resources.stringInputs === "any" || strFlattenIdx === undefined
            ? []
            : [{ op: "call", funcIdx: strFlattenIdx } as const]),
          { op: "call", funcIdx: strEqualsIdx },
        ]
      : undefined;
  const length = (index: number): NeutralInstr[] => [
    get(index),
    { op: "object.as", type: anyStrTypeIdx },
    { op: "record.get", type: anyStrTypeIdx, field: 0 },
  ];
  const stringEqual: NeutralInstr[] | undefined =
    resources.stringInputs === "any" && compareStrings
      ? [...length(2), ...length(3), { op: "i32.eq" }, choose(compareStrings, [constant(0)])]
      : compareStrings;
  const materialize: NeutralInstr[] = [
    { op: "local.get", index: 0 },
    { op: "value.to_object" },
    { op: "local.set", index: 2 },
    { op: "local.get", index: 1 },
    { op: "value.to_object" },
    { op: "local.set", index: 3 },
  ];
  // (#10769) One reference for both, or null for both. Only a value of a foreign host cannot be compared.
  const eachComparable = (op: "object.is" | "object.as"): NeutralInstr[] =>
    [2, 3].flatMap((index) => [get(index), { op, type: COMPARABLE_OBJECT, nullable: true }]);
  const identical: NeutralInstr[] = [
    ...eachComparable("object.is"),
    { op: "i32.and" },
    choose([...eachComparable("object.as"), { op: "object.same" }], [constant(0)]),
  ];
  const bigintEqual = ({ bigint }: BigIntEqualityArm): NeutralInstr[] =>
    bigint.kind === "carrier"
      ? [get(0), { op: "value.to_object" }, get(1), { op: "value.to_object" }, { op: "call", funcIdx: bigint.equalIdx }]
      : [...callValue(0, bigint.toBigIdx), ...callValue(1, bigint.toBigIdx), { op: "i64.eq" }];
  const boolEqual: NeutralInstr[] = [...callValue(0, unboxBoolIdx), ...callValue(1, unboxBoolIdx), { op: "i32.eq" }];
  const numberEqual: NeutralInstr[] = [...callValue(0, unboxNumIdx), ...callValue(1, unboxNumIdx), { op: "f64.eq" }];

  // SameValue numbers: compare f64 bit patterns (NaN==NaN, +0!=-0).
  const sameValueNumbers: NeutralInstr[] = [
    { op: "local.get", index: 0 },
    { op: "call", funcIdx: unboxNumIdx },
    { op: "i64.reinterpret_f64" },
    { op: "local.get", index: 1 },
    { op: "call", funcIdx: unboxNumIdx },
    { op: "i64.reinterpret_f64" },
    { op: "i64.eq" },
    // Every NaN payload/sign denotes the same Number value for SameValue.
    ...[0, 1].flatMap((index): NeutralInstr[] => [
      { op: "local.get", index },
      { op: "call", funcIdx: unboxNumIdx },
      { op: "local.get", index },
      { op: "call", funcIdx: unboxNumIdx },
      { op: "f64.ne" },
    ]),
    { op: "i32.and" },
    { op: "i32.or" },
  ];
  const answerWhen = (test: NeutralInstr[], answer: NeutralInstr[]): NeutralInstr[] => [
    ...test,
    { op: "if", blockType: { kind: "empty" }, then: [...answer, { op: "return" }] },
  ];
  // Native carrier families are disjoint, so a mismatched second operand is unequal.
  const family = (left: NeutralInstr[], right: NeutralInstr[], answer: NeutralInstr[]): NeutralInstr[] =>
    answerWhen(left, [...right, choose(answer, [constant(0)])]);
  const taggedFamily = (test: FuncHandle, answer: NeutralInstr[]): NeutralInstr[] =>
    family(callValue(0, test), callValue(1, test), answer);
  return [
    ...materialize,
    // What is most often equal is one value. Only NaN differs from itself.
    ...answerWhen(
      identical,
      resources.numberEquality === "number-equal"
        ? [...callValue(0, typeofNumIdx), choose(numberEqual, [constant(1)])]
        : [constant(1)],
    ),
    ...answerWhen([get(0), { op: "object.is_null" }], [constant(0)]),
    ...(stringEqual ? family(testRef(2, anyStrTypeIdx), testRef(3, anyStrTypeIdx), stringEqual) : []),
    // The normal number comparison still handles mixed boxes and signed zero.
    ...(resources.i31NumberEquality
      ? answerWhen([...testRef(2, SMALL_INTEGER), ...testRef(3, SMALL_INTEGER), { op: "i32.and" }], [constant(0)])
      : []),
    // Objects compare only by identity.
    ...(resources.identityCarriers
      ? answerWhen(
          [
            ...testRef(2, resources.identityCarriers.ordinary),
            ...testRef(2, resources.identityCarriers.closure),
            { op: "i32.or" },
          ],
          [constant(0)],
        )
      : []),
    ...taggedFamily(typeofNumIdx, resources.numberEquality === "number-equal" ? numberEqual : sameValueNumbers),
    ...taggedFamily(typeofBoolIdx, boolEqual),
    ...(resources.bigint === undefined ? [] : taggedFamily(resources.typeofBigIdx, bigintEqual(resources))),
    constant(0),
  ];
}
