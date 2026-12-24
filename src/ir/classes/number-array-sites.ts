// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9115) The operations on arrays of numbers (`analysis/object-flow/number-arrays.ts`), site by site. Such an array is
 * a struct (`sealed-shapes.ts`) with a vector of f64, whose holes are absent elements, and an ordinary array for every
 * other key: a negative or fractional one, NaN, undefined, and an index so large that the vector would waste memory.
 * That second array exists only after a write under such a key.
 */
import ts from "typescript";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { emitNullishTest } from "../control-flow/logical-select.js";
import { IN_BOUNDS, type IrValueId } from "../core/nodes.js";
import { irDynamic, irVal, type IrClassShape } from "../core/types.js";
import { irVecElemSetSymbol } from "../core/vector-runtime.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { emitF64Hole } from "../numeric/f64-undefined-marker.js";
import { ARRAY_LITERAL_HELPER } from "../program/dynamic-realm-calls.js";
import type { MemberSite } from "./sealed-instances.js";
import { ELEMENTS_SLOT, F64, I32, OPTIONAL_NUMBER as ELEMENT, OTHERS_SLOT, type StructShape } from "./sealed-shapes.js";
import { boxed, emptyContent, fromContent, intoContent, numberOf, provenInstance, unboxed } from "./sealed-values.js";

/** Longer arrays keep the elements behind this index in the second array: 64 MiB of holes are the most a write makes. */
const VECTOR_LIMIT = 1 << 23;

const OBJECT = irVal({ kind: "externref" });

const word = (builder: IrFunctionBuilder, value: number): IrValueId => builder.emitConst({ kind: "i32", value }, I32);

const number = (builder: IrFunctionBuilder, value: number): IrValueId => builder.emitConst({ kind: "f64", value }, F64);

const when = (builder: IrFunctionBuilder, cond: IrValueId, then: () => void, orElse: () => void = () => {}): void =>
  builder.emitIfStmt({ cond, then: builder.collectBodyInstrs(then), else: builder.collectBodyInstrs(orElse) });

/** `key` as a word, and a test whether that is the index the key names and lies below `end`. */
function indexBelow(builder: IrFunctionBuilder, key: IrValueId, end: (index: IrValueId) => IrValueId) {
  const index = builder.emitUnary("i32.trunc_sat_f64_s", key, I32);
  if (builder.wordOf(key) !== undefined) return { index, isBelow: end(index) };
  const isExact = builder.emitBinary("f64.eq", builder.emitUnary("f64.convert_i32_s", index, F64), key, I32);
  return { index, isBelow: builder.emitBinary("i32.and", isExact, end(index), I32) };
}

const setElement = (builder: IrFunctionBuilder, elements: IrValueId, index: IrValueId, content: IrValueId): void => {
  builder.emitCall(irIntrinsicFuncRef(irVecElemSetSymbol(F64)), [elements, index, content], null);
};

/**
 * `key` for the generic operations, which run rarely: as a value that may be undefined, it gives them one call and not the
 * code for an integer index beside it, which would make every loop around an access several times as long.
 */
const genericKey = (builder: IrFunctionBuilder, key: IrValueId): IrValueId =>
  fromContent(builder, intoContent(builder, key, ELEMENT), ELEMENT);

/** The vector, and the second array or null. */
class NumberArray {
  readonly elements: IrValueId;

  constructor(
    private readonly builder: IrFunctionBuilder,
    private readonly array: IrValueId,
    shape: IrClassShape,
  ) {
    this.elements = builder.emitClassGet(array, ELEMENTS_SLOT, shape.fields[1]!.type);
  }

  /** What the second array answers, or `none` where there is none. */
  ofOthers(read: (others: IrValueId) => IrValueId, none: () => IrValueId): IrValueId {
    const { builder } = this;
    const others = builder.emitClassGet(this.array, OTHERS_SLOT, OBJECT);
    const present = () => read(builder.emitBox(others, irDynamic()));
    return builder.emitIfElseValue(builder.emitRefIsNull(others), none, present, F64);
  }

  /** The second array, made for the first key that needs it. */
  others(): IrValueId {
    const { builder, array } = this;
    const isMissing = builder.emitRefIsNull(builder.emitClassGet(array, OTHERS_SLOT, OBJECT));
    when(builder, isMissing, () => {
      const made = builder.emitCall(irRuntimeFuncRef(ARRAY_LITERAL_HELPER), [number(builder, 0)], irDynamic())!;
      builder.emitClassSet(array, OTHERS_SLOT, builder.emitCoerceToExternref(made));
    });
    return builder.emitBox(builder.emitClassGet(array, OTHERS_SLOT, OBJECT), irDynamic());
  }
}

const lengthKey = (builder: IrFunctionBuilder): IrValueId =>
  builder.emitBox(builder.emitStringConst("length"), irDynamic(JS_TAG_IDS.String));

/** `a[key]`, or `a.length` where there is no `key`, where every value of `a` besides null and undefined is an array of numbers. */
export class NumberArrayMember implements MemberSite {
  constructor(
    private readonly mayBeNullish: boolean,
    private readonly struct: StructShape,
  ) {}

  read(builder: IrFunctionBuilder, receiver: IrValueId, key?: IrValueId): IrValueId {
    // The generic [[Get]] of null and undefined throws.
    const generic = () => builder.emitDynMemberGet(receiver, key ? genericKey(builder, key) : lengthKey(builder));
    if (this.mayBeNullish) when(builder, emitNullishTest(builder, receiver), generic);
    const array = this.arrayOf(builder, receiver);
    return key ? this.element(builder, array, key) : this.length(builder, array);
  }

  readDynamic(builder: IrFunctionBuilder, receiver: IrValueId, key?: IrValueId): IrValueId {
    return boxed(builder, this.read(builder, receiver, key));
  }

  private arrayOf(builder: IrFunctionBuilder, receiver: IrValueId): NumberArray {
    const { shape } = this.struct;
    return new NumberArray(builder, provenInstance(builder, receiver, shape), shape);
  }

  private element(builder: IrFunctionBuilder, array: NumberArray, key: IrValueId): IrValueId {
    const { elements } = array;
    const { index, isBelow } = indexBelow(builder, numberOf(builder, key, true), (at) =>
      builder.emitBinary("i32.lt_u", at, builder.emitVecLenI32(elements), I32),
    );
    const other = () =>
      array.ofOthers(
        (others) => intoContent(builder, builder.emitDynMemberGet(others, genericKey(builder, key)), ELEMENT),
        () => emitF64Hole(builder),
      );
    const own = () => builder.emitVecGet(elements, index, F64, IN_BOUNDS);
    return fromContent(builder, builder.emitIfElseValue(isBelow, own, other, F64), ELEMENT);
  }

  private length(builder: IrFunctionBuilder, array: NumberArray): IrValueId {
    const length = builder.emitVecLen(array.elements);
    return array.ofOthers(
      (others) => {
        const other = unboxed(builder, builder.emitDynMemberGet(others, lengthKey(builder)), F64);
        return builder.emitSelect(builder.emitBinary("f64.gt", other, length, I32), other, length, F64);
      },
      () => length,
    );
  }

  /** The [[Set]] of an element: `length` is only read. */
  write(builder: IrFunctionBuilder, receiver: IrValueId, value: IrValueId, sloppy: boolean, key?: IrValueId): void {
    if (!key) throw new Error("the length of an array of numbers is not written");
    const content = intoContent(builder, value, ELEMENT);
    const stored = fromContent(builder, content, ELEMENT);
    const generic = (target: IrValueId) => builder.emitDynMemberSet(target, genericKey(builder, key), stored, sloppy);
    if (this.mayBeNullish) when(builder, emitNullishTest(builder, receiver), () => generic(receiver));
    const array = this.arrayOf(builder, receiver);
    const { elements } = array;
    const { index, isBelow } = indexBelow(builder, numberOf(builder, key, true), (at) =>
      builder.emitBinary("i32.lt_u", at, word(builder, VECTOR_LIMIT), I32),
    );
    const own = () =>
      when(
        builder,
        builder.emitBinary("i32.lt_u", index, builder.emitVecLenI32(elements), I32),
        () => builder.emitVecSet(elements, index, content, IN_BOUNDS),
        () => setElement(builder, elements, index, content),
      );
    when(builder, isBelow, own, () => generic(array.others()));
  }
}

/** What the lowering of the code around it supplies. */
export interface NumberArraySource {
  /** An element or a length: a number or undefined. */
  lower(element: ts.Expression): IrValueId;
  /** The call or `new` as an ordinary one, whose length no vector has: it may be no length, or undefined, an element. */
  makeOrdinary(length: IrValueId): IrValueId;
}

/** The array that a literal, `new Array(…)` or `Array(…)` makes. */
export function makeNumberArray(
  builder: IrFunctionBuilder,
  node: ts.Expression,
  { shape }: StructShape,
  source: NumberArraySource,
): IrValueId {
  const make = (elements: IrValueId, others: IrValueId): IrValueId => {
    // No null prototype: that is the mark of an instance that stands for undefined.
    const prototype = builder.emitCoerceToExternref(builder.emitDynUndefined());
    return builder.emitBox(builder.emitClassNew(shape, [prototype, elements, others]), irDynamic());
  };
  const noOthers = () => emptyContent(builder, { kind: "object", type: OBJECT });
  const [, { type }] = shape.fields as readonly [unknown, (typeof shape.fields)[number]];
  if (ts.isArrayLiteralExpression(node)) {
    const elements = node.elements.map((element) =>
      ts.isOmittedExpression(element) ? emitF64Hole(builder) : intoContent(builder, source.lower(element), ELEMENT),
    );
    return make(builder.emitVecNewFixed(elements, F64, type), noOthers());
  }
  const [argument] = (node as ts.NewExpression | ts.CallExpression).arguments ?? [];
  const elements = (): IrValueId => builder.emitVecNewFixed([], F64, type);
  if (!argument) return make(elements(), noOthers());
  const length = source.lower(argument);
  const { index, isBelow } = indexBelow(builder, numberOf(builder, length, true), (at) =>
    builder.emitBinary("i32.le_u", at, word(builder, VECTOR_LIMIT), I32),
  );
  const holes = elements();
  const fill = () => {
    const last = builder.emitBinary("i32.sub", index, word(builder, 1), I32);
    when(builder, index, () => setElement(builder, holes, last, emitF64Hole(builder)));
    return noOthers();
  };
  const ordinary = () => builder.emitCoerceToExternref(source.makeOrdinary(boxed(builder, length)));
  return make(holes, builder.emitIfElseValue(isBelow, fill, ordinary, OBJECT));
}
