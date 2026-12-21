// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle, Instr, TypeHandle } from "../../../wasm/model/instructions.js";
import { EQ_HEAP_TYPE, I31_HEAP_TYPE } from "./prototype-receiver-bodies.js";

/** Actual dependencies of the complete existing SameValue dispatch. No provider is inferred from a signature. */
export type ObjectSameValueResources = PrimitiveEqualityResources & (BigIntEqualityArm | NoBigIntEqualityArm);
interface PrimitiveEqualityResources {
  readonly typeofNumIdx: FuncHandle;
  readonly typeofBoolIdx: FuncHandle;
  readonly unboxNumIdx: FuncHandle;
  readonly unboxBoolIdx: FuncHandle;
  /**
   * (#7354 D1) The number rule: SameValue's by default (equal bit patterns, every NaN equal), or
   * IsStrictlyEqual's Number::equal (`f64.eq`: `NaN !== NaN`, `+0 === -0`).
   */
  readonly numberEquality?: "number-equal";
  /** The issued native Number boxing uses i31 for exact signed integers. */
  readonly i31NumberEquality?: true;
  /** Reserved native JS object roots, including their declared subtypes. Used only by strict equality. */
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
export function buildObjectSameValueBody(resources: ObjectSameValueResources): Instr[] {
  const { typeofNumIdx, typeofBoolIdx, unboxNumIdx, unboxBoolIdx, anyStrTypeIdx, strFlattenIdx, strEqualsIdx } =
    resources;

  // params: a=0, b=1 ; locals: aa=2 (anyref), ba=3 (anyref)
  const get = (index: number): Instr => ({ op: "local.get", index });
  const callValue = (index: number, tagIdx: FuncHandle): Instr[] => [get(index), { op: "call", funcIdx: tagIdx }];
  const testRef = (index: number, typeIdx: TypeHandle): Instr[] => [get(index), { op: "ref.test", typeIdx }];
  const bothTag = (tagIdx: FuncHandle): Instr[] => [
    ...callValue(0, tagIdx),
    ...callValue(1, tagIdx),
    { op: "i32.and" },
  ];
  // The anyref temporaries are materialized before the string and identity comparisons.
  const refEqual = (): Instr[] => [
    get(2),
    { op: "ref.cast", typeIdx: EQ_HEAP_TYPE },
    get(3),
    { op: "ref.cast", typeIdx: EQ_HEAP_TYPE },
    { op: "ref.eq" },
  ];
  const constant = (value: number): Instr => ({ op: "i32.const", value });
  const choose = (then: Instr[], alternate: Instr[]): Instr => ({
    op: "if",
    blockType: { kind: "val", type: { kind: "i32" } },
    then,
    else: alternate,
  });
  const refIdentityArm: Instr[] = [
    ...testRef(2, EQ_HEAP_TYPE),
    ...testRef(3, EQ_HEAP_TYPE),
    { op: "i32.and" },
    choose(refEqual(), [constant(0)]),
  ];
  // The native comparator accepts ropes and slices. Check their UTF-16 lengths
  // before requesting the content comparison. Other providers need flat inputs.
  const compareStrings: Instr[] | undefined =
    (resources.stringInputs === "any" || strFlattenIdx !== undefined) &&
    strEqualsIdx !== undefined &&
    anyStrTypeIdx >= 0
      ? [
          get(2),
          { op: "ref.cast", typeIdx: anyStrTypeIdx },
          ...(resources.stringInputs === "any" || strFlattenIdx === undefined
            ? []
            : [{ op: "call", funcIdx: strFlattenIdx } as const]),
          get(3),
          { op: "ref.cast", typeIdx: anyStrTypeIdx },
          ...(resources.stringInputs === "any" || strFlattenIdx === undefined
            ? []
            : [{ op: "call", funcIdx: strFlattenIdx } as const]),
          { op: "call", funcIdx: strEqualsIdx },
        ]
      : undefined;
  const length = (index: number): Instr[] => [
    get(index),
    { op: "ref.cast", typeIdx: anyStrTypeIdx },
    { op: "struct.get", typeIdx: anyStrTypeIdx, fieldIdx: 0 },
  ];
  const stringEqual: Instr[] | undefined =
    resources.stringInputs === "any" && compareStrings
      ? [...length(2), ...length(3), { op: "i32.eq" }, choose(compareStrings, [constant(0)])]
      : compareStrings;
  const materialize: Instr[] = [
    { op: "local.get", index: 0 },
    { op: "any.convert_extern" },
    { op: "local.set", index: 2 },
    { op: "local.get", index: 1 },
    { op: "any.convert_extern" },
    { op: "local.set", index: 3 },
  ];
  const bigintEqual = ({ bigint }: BigIntEqualityArm): Instr[] =>
    bigint.kind === "carrier"
      ? [
          get(0),
          { op: "any.convert_extern" },
          get(1),
          { op: "any.convert_extern" },
          { op: "call", funcIdx: bigint.equalIdx },
        ]
      : [...callValue(0, bigint.toBigIdx), ...callValue(1, bigint.toBigIdx), { op: "i64.eq" }];
  const boolEqual: Instr[] = [...callValue(0, unboxBoolIdx), ...callValue(1, unboxBoolIdx), { op: "i32.eq" }];
  const numberEqual: Instr[] = [...callValue(0, unboxNumIdx), ...callValue(1, unboxNumIdx), { op: "f64.eq" }];
  const isNull = (index: number): Instr[] => [get(index), { op: "ref.is_null" }];

  if (resources.numberEquality === "number-equal") {
    const answerWhen = (test: Instr[], answer: Instr[]): Instr[] => [
      ...test,
      { op: "if", blockType: { kind: "empty" }, then: [...answer, { op: "return" }] },
    ];
    // Native carrier families are disjoint, so a mismatched second operand is unequal.
    const family = (left: Instr[], right: Instr[], answer: Instr[]): Instr[] =>
      answerWhen(left, [...right, choose(answer, [constant(0)])]);
    const taggedFamily = (test: FuncHandle, answer: Instr[]): Instr[] =>
      family(callValue(0, test), callValue(1, test), answer);
    return [
      ...answerWhen(isNull(0), isNull(1)),
      ...materialize,
      // Native string identity skips only the private flatten memoization.
      ...(stringEqual
        ? family(testRef(2, anyStrTypeIdx), testRef(3, anyStrTypeIdx), [
            ...refEqual(),
            choose([constant(1)], stringEqual),
          ])
        : []),
      // Only a pair of i31s is comparable by payload identity. The normal
      // number comparison still handles mixed boxes, NaN and signed zero.
      ...(resources.i31NumberEquality
        ? answerWhen([...testRef(2, I31_HEAP_TYPE), ...testRef(3, I31_HEAP_TYPE), { op: "i32.and" }], refEqual())
        : []),
      // Objects compare only by identity, even when the right value is from another carrier family.
      ...(resources.identityCarriers
        ? family(
            [
              ...testRef(2, resources.identityCarriers.ordinary),
              ...testRef(2, resources.identityCarriers.closure),
              { op: "i32.or" },
            ],
            testRef(3, EQ_HEAP_TYPE),
            refEqual(),
          )
        : []),
      ...taggedFamily(typeofNumIdx, numberEqual),
      ...taggedFamily(typeofBoolIdx, boolEqual),
      ...(resources.bigint === undefined ? [] : taggedFamily(resources.typeofBigIdx, bigintEqual(resources))),
      ...refIdentityArm,
    ];
  }

  const identityArm: Instr[] = [
    ...materialize,
    ...(stringEqual
      ? [
          ...testRef(2, anyStrTypeIdx),
          ...testRef(3, anyStrTypeIdx),
          { op: "i32.and" } as const,
          choose(stringEqual, refIdentityArm),
        ]
      : refIdentityArm),
  ];
  // SameValue numbers: compare f64 bit patterns (NaN==NaN, +0!=-0).
  const sameValueNumbers: Instr[] = [
    { op: "local.get", index: 0 },
    { op: "call", funcIdx: unboxNumIdx },
    { op: "i64.reinterpret_f64" },
    { op: "local.get", index: 1 },
    { op: "call", funcIdx: unboxNumIdx },
    { op: "i64.reinterpret_f64" },
    { op: "i64.eq" },
    // Every NaN payload/sign denotes the same Number value for SameValue.
    ...[0, 1].flatMap((index): Instr[] => [
      { op: "local.get", index },
      { op: "call", funcIdx: unboxNumIdx },
      { op: "local.get", index },
      { op: "call", funcIdx: unboxNumIdx },
      { op: "f64.ne" },
    ]),
    { op: "i32.and" },
    { op: "i32.or" },
  ];
  const pair = (test: FuncHandle, equal: Instr[], alternate: Instr[]): Instr[] => [
    ...bothTag(test),
    choose(equal, alternate),
  ];
  const bigintOrIdentity =
    resources.bigint === undefined ? identityArm : pair(resources.typeofBigIdx, bigintEqual(resources), identityArm);
  return [
    ...isNull(0),
    ...isNull(1),
    { op: "i32.and" },
    choose([constant(1)], pair(typeofNumIdx, sameValueNumbers, pair(typeofBoolIdx, boolEqual, bigintOrIdentity))),
  ];
}
