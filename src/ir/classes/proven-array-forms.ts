// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9115, #9151, #9480) The two forms of a proven array (`analysis/object-flow/proven-arrays.ts`).
 *
 * - One that nothing changes is its elements and no more: a Wasm array.
 * - Every other one is a struct (`sealed-shapes.ts`) with a vector, whose holes are absent elements, and an ordinary array
 *   for every other key: a negative or fractional one, NaN, undefined, and an index so large that the vector would waste
 *   memory. That second array exists only after a store under such a key, or of such a length.
 *
 * What the vector holds of an element is the business of `proven-array-elements.ts`.
 */
import ts from "typescript";
import { emitIsExactIndex } from "../arrays/array-element-lowering.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { IN_BOUNDS, type IrValueId } from "../core/nodes.js";
import { irDynamic, type IrType, irVec } from "../core/types.js";
import { irVecElemSetSymbol, irVecOperationSymbol } from "../core/vector-runtime.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { ARRAY_LITERAL_HELPER } from "../program/dynamic-realm-calls.js";
import { type ArrayElements, arrayElements } from "./proven-array-elements.js";
import type { RareArm } from "../../wasm/model/instructions.js";

import type { SealedArray } from "./sealed-facts.js";
import { CARRIER, ELEMENTS_SLOT, F64, I32, OPTIONAL_NUMBER, OTHERS_SLOT, type SealedShapes } from "./sealed-shapes.js";
import { boxed, emptyContent, fromContent, intoContent, numberOf, provenInstance, unboxed } from "./sealed-values.js";

/** Longer arrays keep the elements behind this index in the second array: 64 MiB of holes are the most a write makes. */
const VECTOR_LIMIT = 1 << 23;

const word = (builder: IrFunctionBuilder, value: number): IrValueId => builder.emitConst({ kind: "i32", value }, I32);

const number = (builder: IrFunctionBuilder, value: number): IrValueId => builder.emitConst({ kind: "f64", value }, F64);

const when = (
  builder: IrFunctionBuilder,
  cond: IrValueId,
  then: () => void,
  orElse: () => void = () => {},
  rare?: RareArm,
): void =>
  builder.emitIfStmt({ cond, then: builder.collectBodyInstrs(then), else: builder.collectBodyInstrs(orElse), rare });

/** `key` as a word, and a test whether that is the index the key names and lies below `end`. */
function indexBelow(builder: IrFunctionBuilder, key: IrValueId, end: (index: IrValueId) => IrValueId) {
  const index = builder.emitUnary("i32.trunc_sat_f64_s", key, I32);
  if (builder.wordOf(key) !== undefined) return { index, isBelow: end(index) };
  return { index, isBelow: builder.emitBinary("i32.and", emitIsExactIndex(index, key, builder), end(index), I32) };
}

/** The key of an access: as a number, which a hole stands for undefined in, and as a value for the generic operations. */
interface ElementKey {
  readonly number: IrValueId;
  readonly generic: () => IrValueId;
}

/**
 * The generic operations run rarely. As a value that may be undefined, the key gives them one call and not the code for an
 * integer index beside it, which would make every loop around an access several times as long.
 */
function numberKey(builder: IrFunctionBuilder, key: IrValueId): ElementKey {
  const generic = () => fromContent(builder, intoContent(builder, key, OPTIONAL_NUMBER), OPTIONAL_NUMBER);
  return { number: key, generic };
}

export const isNumberAlone = (builder: IrFunctionBuilder, value: IrValueId): boolean =>
  builder.typeOf(builder.boxOperand(value) ?? value).kind !== "dynamic";

/** The site's `value` as a key, which is a number or undefined. */
export function elementKey(builder: IrFunctionBuilder, value: IrValueId): ElementKey {
  if (isNumberAlone(builder, value)) return numberKey(builder, numberOf(builder, value, false));
  const content = intoContent(builder, value, OPTIONAL_NUMBER);
  return { number: content, generic: () => fromContent(builder, content, OPTIONAL_NUMBER) };
}

export const lengthKey = (builder: IrFunctionBuilder): IrValueId =>
  builder.emitBox(builder.emitStringConst("length"), irDynamic(JS_TAG_IDS.String));

/** Grows the vector where it has no such index yet. */
const setElement = (
  builder: IrFunctionBuilder,
  { type, stored }: ArrayElements,
  vector: IrValueId,
  index: IrValueId,
  content: IrValueId,
): void => void builder.emitCall(irIntrinsicFuncRef(irVecElemSetSymbol(type)), [vector, index, stored(content)], null);

/** An array that has its elements in `vector`. */
class ProvenArray {
  constructor(
    protected readonly builder: IrFunctionBuilder,
    protected readonly vector: IrValueId,
    protected readonly elements: ArrayElements,
  ) {}

  /** The content of the element under `key`. */
  read(key: ElementKey): IrValueId {
    const { index, isBelow } = this.present(key.number);
    const { content } = this.elements;
    const own = () => this.get(index);
    return this.builder.emitIfElseValue(isBelow, own, () => this.readAbsent(key), content, "else");
  }

  /** What is under a key that is no index of the vector. */
  protected readAbsent(_key: ElementKey): IrValueId {
    return this.elements.hole();
  }

  /** The index that `key` names, and whether the vector has it. */
  protected present(key: IrValueId) {
    return indexBelow(this.builder, key, (at) =>
      this.builder.emitBinary("i32.lt_u", at, this.builder.emitVecLenI32(this.vector), I32),
    );
  }

  protected get(index: IrValueId): IrValueId {
    return this.elements.loaded(this.builder.emitVecGet(this.vector, index, this.elements.type, IN_BOUNDS));
  }

  length(): IrValueId {
    return this.builder.emitVecLen(this.vector);
  }
}

/** The vector, and the second array or null: every index that the vector could hold is only there. */
class GrowingArray extends ProvenArray {
  constructor(
    builder: IrFunctionBuilder,
    private readonly array: IrValueId,
    elements: ArrayElements,
  ) {
    super(builder, builder.emitClassGet(array, ELEMENTS_SLOT, irVec(elements.type)), elements);
  }

  #hasOthers(): IrValueId {
    return this.builder.emitUnary("i32.eqz", this.builder.emitRefIsNull(this.#readOthers()), I32);
  }

  #readOthers = (): IrValueId => this.builder.emitClassGet(this.array, OTHERS_SLOT, CARRIER);

  /** What the second array answers, or `none` where there is none. */
  #ofOthers(type: IrType, read: (others: IrValueId) => IrValueId, none: () => IrValueId): IrValueId {
    const { builder } = this;
    const others = this.#readOthers();
    const present = () => read(builder.emitBox(others, irDynamic()));
    return builder.emitIfElseValue(builder.emitRefIsNull(others), none, present, type);
  }

  /** The second array, made for the first key that needs it. */
  #others(): IrValueId {
    const { builder, array } = this;
    when(builder, builder.emitRefIsNull(this.#readOthers()), () => {
      const made = builder.emitCall(irRuntimeFuncRef(ARRAY_LITERAL_HELPER), [number(builder, 0)], irDynamic())!;
      builder.emitClassSet(array, OTHERS_SLOT, builder.emitCoerceToExternref(made));
    });
    return builder.emitBox(this.#readOthers(), irDynamic());
  }

  protected override readAbsent({ generic }: ElementKey): IrValueId {
    const { builder, elements } = this;
    const read = (others: IrValueId) => elements.into(builder.emitDynMemberGet(others, generic()));
    return this.#ofOthers(elements.content, read, elements.hole);
  }

  #set(index: IrValueId, content: IrValueId): void {
    this.builder.emitVecSet(this.vector, index, this.elements.stored(content), IN_BOUNDS);
  }

  write({ number: key, generic }: ElementKey, content: IrValueId): void {
    const { builder, elements } = this;
    const { index, isBelow } = this.present(key);
    const other = () => void builder.emitDynMemberSet(this.#others(), generic(), elements.from(content), false);
    const absent = () => {
      const next = indexBelow(builder, key, (at) =>
        builder.emitBinary("i32.lt_u", at, word(builder, VECTOR_LIMIT), I32),
      );
      when(builder, next.isBelow, () => setElement(builder, elements, this.vector, next.index, content), other);
    };
    when(builder, isBelow, () => this.#set(index, content), absent, "else");
  }

  override length(): IrValueId {
    const { builder } = this;
    const length = super.length();
    return this.#ofOthers(
      F64,
      (others) => {
        // One call, and not the code that a dynamic read has at its place: a function around it can then be inlined.
        const get = irIntrinsicFuncRef("js.object.get");
        const other = unboxed(builder, builder.emitCall(get, [others, lengthKey(builder), others], irDynamic())!, F64);
        return builder.emitSelect(builder.emitBinary("f64.gt", other, length, I32), other, length, F64);
      },
      () => length,
    );
  }

  /** The [[Set]] of `length`, a number. The second array throws for one that is no length. */
  setLength(length: IrValueId): void {
    const { builder, elements } = this;
    const { index, isBelow } = indexBelow(builder, length, (at) =>
      builder.emitBinary("i32.le_u", at, word(builder, VECTOR_LIMIT), I32),
    );
    const inOthers = () =>
      void builder.emitDynMemberSet(this.#others(), lengthKey(builder), boxed(builder, length), false);
    const own = () => {
      const before = builder.emitVecLenI32(this.vector);
      const last = () => builder.emitBinary("i32.sub", index, word(builder, 1), I32);
      const grow = () =>
        when(builder, builder.emitBinary("i32.gt_u", index, before, I32), () =>
          setElement(builder, elements, this.vector, last(), elements.hole()),
        );
      const shorten = () => {
        const fill = irIntrinsicFuncRef(irVecOperationSymbol("fill", elements.type));
        builder.emitCall(fill, [this.vector, elements.stored(elements.hole()), index, before], null);
        builder.emitVecSetLength(this.vector, index);
      };
      when(builder, builder.emitBinary("i32.lt_u", index, before, I32), shorten, grow);
      when(builder, this.#hasOthers(), inOthers);
    };
    when(builder, isBelow, own, inOthers);
  }

  /** Appends the elements, and gives the length. */
  push(contents: readonly IrValueId[]): IrValueId {
    const { builder, elements } = this;
    const { length: count } = contents;
    if (count === 0) return this.length();
    const length = builder.emitVecLenI32(this.vector);
    const slowly = () => {
      const end = this.length();
      const after = (index: number) => builder.emitBinary("f64.add", end, number(builder, index), F64);
      contents.forEach((content, index) => this.write(numberKey(builder, index ? after(index) : end), content));
      const next = after(count);
      // It throws where the array gets too long.
      this.setLength(next);
      return next;
    };
    const quickly = () => {
      const after = (index: number) => builder.emitBinary("i32.add", length, word(builder, index), I32);
      contents.forEach((content, index) =>
        setElement(builder, elements, this.vector, index ? after(index) : length, content),
      );
      return builder.emitUnary("f64.convert_i32_s", after(count), F64);
    };
    const isFull = builder.emitBinary("i32.ge_u", length, word(builder, VECTOR_LIMIT - count + 1), I32);
    return builder.emitIfElseValue(builder.emitBinary("i32.or", isFull, this.#hasOthers(), I32), slowly, quickly, F64);
  }

  /** Takes the last element away, and gives its content. */
  pop(): IrValueId {
    const { builder, elements } = this;
    const slowly = () => {
      const last = builder.emitBinary("f64.sub", this.length(), number(builder, 1), F64);
      const isEmpty = builder.emitBinary("f64.lt", last, number(builder, 0), I32);
      const present = () => {
        const content = this.read(numberKey(builder, last));
        this.setLength(last);
        return content;
      };
      return builder.emitIfElseValue(isEmpty, elements.hole, present, elements.content);
    };
    const quickly = () => {
      const last = builder.emitBinary("i32.sub", builder.emitVecLenI32(this.vector), word(builder, 1), I32);
      const content = this.get(last);
      this.#set(last, elements.hole());
      builder.emitVecSetLength(this.vector, last);
      return content;
    };
    const isEmpty = builder.emitUnary("i32.eqz", builder.emitVecLenI32(this.vector), I32);
    const isSlow = builder.emitBinary("i32.or", isEmpty, this.#hasOthers(), I32);
    return builder.emitIfElseValue(isSlow, slowly, quickly, elements.content);
  }
}

const instanceAt = (builder: IrFunctionBuilder, value: IrValueId, array: SealedArray, shapes: SealedShapes) =>
  provenInstance(builder, value, shapes.arrayOf(array).shape);

/** `value`, which is a growing one of the `array`s. */
export const growingArray = (builder: IrFunctionBuilder, value: IrValueId, array: SealedArray, shapes: SealedShapes) =>
  new GrowingArray(builder, instanceAt(builder, value, array, shapes), arrayElements(builder, array, shapes));

/** `value`, which is one of the `array`s, for reading. */
export const provenArray = (
  builder: IrFunctionBuilder,
  value: IrValueId,
  array: SealedArray,
  shapes: SealedShapes,
): ProvenArray =>
  array.form === "growing"
    ? growingArray(builder, value, array, shapes)
    : new ProvenArray(builder, instanceAt(builder, value, array, shapes), arrayElements(builder, array, shapes));

/** What the lowering of the code around it supplies. */
export interface ArraySource {
  /** An element or a length. */
  lower(element: ts.Expression): IrValueId;
  /** The call or `new` as an ordinary one, whose length no vector has: it may be no length, or undefined, an element. */
  makeOrdinary(length: IrValueId): IrValueId;
}

/** The array that a literal, `new Array(…)` or `Array(…)` makes. */
export function makeProvenArray(
  builder: IrFunctionBuilder,
  node: ts.Expression,
  array: SealedArray,
  shapes: SealedShapes,
  source: ArraySource,
): IrValueId {
  const { shape } = shapes.arrayOf(array);
  const elements = arrayElements(builder, array, shapes);
  const { type, hole, into, stored } = elements;
  const held = (contents: readonly IrValueId[], as: IrType) => builder.emitVecNewFixed(contents.map(stored), type, as);
  const make = (contents: readonly IrValueId[], others: (made: IrValueId) => IrValueId): IrValueId => {
    const made = held(contents, irVec(type));
    // No null prototype: that is the mark of an instance that stands for undefined.
    const prototype = builder.emitCoerceToExternref(builder.emitDynUndefined());
    return builder.emitBox(builder.emitClassNew(shape, [prototype, made, others(made)]), irDynamic());
  };
  const noOthers = () => emptyContent(builder, { kind: "object", type: CARRIER });
  if (ts.isArrayLiteralExpression(node)) {
    const each = (element: ts.Expression) => (ts.isOmittedExpression(element) ? hole() : into(source.lower(element)));
    const contents = node.elements.map(each);
    if (array.form === "growing") return make(contents, noOthers);
    return builder.emitBox(held(contents, { kind: "class", shape }), irDynamic());
  }
  const [argument] = (node as ts.NewExpression | ts.CallExpression).arguments ?? [];
  if (!argument) return make([], noOthers);
  const length = source.lower(argument);
  const { index, isBelow } = indexBelow(builder, numberOf(builder, length, true), (at) =>
    builder.emitBinary("i32.le_u", at, word(builder, VECTOR_LIMIT), I32),
  );
  const ordinary = () => builder.emitCoerceToExternref(source.makeOrdinary(boxed(builder, length)));
  return make([], (made) => {
    const fill = () => {
      const last = builder.emitBinary("i32.sub", index, word(builder, 1), I32);
      when(builder, index, () => setElement(builder, elements, made, last, hole()));
      return noOthers();
    };
    return builder.emitIfElseValue(isBelow, fill, ordinary, CARRIER);
  });
}
