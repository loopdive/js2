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
   * every NaN equal), or IsStrictlyEqual's Number::equal (`f64.eq`: `NaN !== NaN`, `+0 === -0`). Absent: SameValue
   * over the direct code generator's carriers, tested pair by pair.
   */
  readonly numberEquality?: "same-value" | "number-equal";
  /** The issued native Number boxing uses i31 for exact signed integers. */
  readonly i31NumberEquality?: true;
  /** Reserved native JS object roots, including their declared subtypes. Read only with `numberEquality`. */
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
  const bothTag = (tagIdx: FuncHandle): NeutralInstr[] => [
    ...callValue(0, tagIdx),
    ...callValue(1, tagIdx),
    { op: "i32.and" },
  ];
  // The anyref temporaries are materialized before the string and identity comparisons.
  const refEqual = (): NeutralInstr[] => [
    get(2),
    { op: "object.as", type: COMPARABLE_OBJECT },
    get(3),
    { op: "object.as", type: COMPARABLE_OBJECT },
    { op: "object.same" },
  ];
  const constant = (value: number): PlainInstr => ({ op: "i32.const", value });
  const choose = (then: NeutralInstr[], alternate: NeutralInstr[]): NeutralInstr => ({
    op: "if",
    blockType: { kind: "val", type: { kind: "i32" } },
    then,
    else: alternate,
  });
  const refIdentityArm: NeutralInstr[] = [
    ...testRef(2, COMPARABLE_OBJECT),
    ...testRef(3, COMPARABLE_OBJECT),
    { op: "i32.and" },
    choose(refEqual(), [constant(0)]),
  ];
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
  const bigintEqual = ({ bigint }: BigIntEqualityArm): NeutralInstr[] =>
    bigint.kind === "carrier"
      ? [get(0), { op: "value.to_object" }, get(1), { op: "value.to_object" }, { op: "call", funcIdx: bigint.equalIdx }]
      : [...callValue(0, bigint.toBigIdx), ...callValue(1, bigint.toBigIdx), { op: "i64.eq" }];
  const boolEqual: NeutralInstr[] = [...callValue(0, unboxBoolIdx), ...callValue(1, unboxBoolIdx), { op: "i32.eq" }];
  const numberEqual: NeutralInstr[] = [...callValue(0, unboxNumIdx), ...callValue(1, unboxNumIdx), { op: "f64.eq" }];
  const isNull = (index: number): NeutralInstr[] => [get(index), { op: "object.is_null" }];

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
  if (resources.numberEquality !== undefined) {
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
        ? answerWhen([...testRef(2, SMALL_INTEGER), ...testRef(3, SMALL_INTEGER), { op: "i32.and" }], refEqual())
        : []),
      // Objects compare only by identity, even when the right value is from another carrier family.
      ...(resources.identityCarriers
        ? family(
            [
              ...testRef(2, resources.identityCarriers.ordinary),
              ...testRef(2, resources.identityCarriers.closure),
              { op: "i32.or" },
            ],
            testRef(3, COMPARABLE_OBJECT),
            refEqual(),
          )
        : []),
      ...taggedFamily(typeofNumIdx, resources.numberEquality === "number-equal" ? numberEqual : sameValueNumbers),
      ...taggedFamily(typeofBoolIdx, boolEqual),
      ...(resources.bigint === undefined ? [] : taggedFamily(resources.typeofBigIdx, bigintEqual(resources))),
      ...refIdentityArm,
    ];
  }

  const identityArm: NeutralInstr[] = [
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
  const pair = (test: FuncHandle, equal: NeutralInstr[], alternate: NeutralInstr[]): NeutralInstr[] => [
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
