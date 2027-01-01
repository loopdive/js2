// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9115, #9151, #9480) The two forms of a proven array (`analysis/object-flow/proven-arrays.ts`).
 *
 * - One that nothing changes is its elements and no more: a Wasm array.
 * - Every other one is a struct (`sealed-shapes.ts`) with a vector, whose holes are absent elements, and an ordinary array
 *   for every other key: a negative or fractional one, NaN, undefined, and an index so large that the vector would waste
 *   memory. That second array exists only after a store under such a key, or of such a length.
 * - (#9664) The vector of a dense one has no holes: what would leave some goes into the second array. An element of the
 *   vector comes before one that the second array still has from then.
 *
 * (#10720) `proven-array-words.ts` has the growing form for int32s.
 *
 * What the vector holds of an element is the business of `proven-array-elements.ts`, and which keys it has that of
 * `proven-array-keys.ts`.
 */
import type { RareArm } from "../../wasm/model/instructions.js";
import { placeLoop } from "../arrays/place-loops.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { IN_BOUNDS, type IrValueId } from "../core/nodes.js";
import { irDynamic, type IrType, irVec } from "../core/types.js";
import { irVecOperationSymbol } from "../core/vector-runtime.js";
import { ARRAY_LITERAL_HELPER } from "../program/dynamic-realm-calls.js";
import { type ArrayElements, blankContent, clearElements, setElement, storeElement } from "./proven-array-elements.js";
import {
  type ElementKey,
  indexBelow,
  lengthInVector,
  lengthKey,
  number,
  numberKey,
  VECTOR_LIMIT,
  word,
} from "./proven-array-keys.js";
import { CARRIER, ELEMENTS_SLOT, F64, I32, I64, OTHERS_SLOT } from "./sealed-shapes.js";
import { boxed, unboxed } from "./sealed-values.js";

export const when = (
  builder: IrFunctionBuilder,
  cond: IrValueId,
  then: () => void,
  orElse: () => void = () => {},
  rare?: RareArm,
): void =>
  builder.emitIfStmt({ cond, then: builder.collectBodyInstrs(then), else: builder.collectBodyInstrs(orElse), rare });

const asWord = (builder: IrFunctionBuilder, index: IrValueId): IrValueId =>
  builder.emitUnary("i32.trunc_sat_f64_s", index, I32);

/** Places of an array as numbers, neither of them behind its end. */
export interface ElementRange {
  readonly start: IrValueId;
  readonly end: IrValueId;
}

/** An array that has its elements in `vector`. */
export class ProvenArray {
  constructor(
    protected readonly builder: IrFunctionBuilder,
    protected readonly vector: IrValueId,
    readonly elements: ArrayElements,
  ) {}

  /** The content of the element under `key`. */
  read(key: ElementKey): IrValueId {
    const { index, isBelow } = this.present(key.number);
    const { content } = this.elements;
    const own = () => this.get(index);
    return this.builder.emitIfElseValue(isBelow, own, () => this.readAbsent(key), content, "else");
  }

  /** (#9698) The element that `a[a.length - distance]` names. */
  readFromEnd(distance: number): IrValueId {
    const { builder } = this;
    const { index, isBelow } = this.fromEnd(distance);
    const own = () => this.get(index);
    const other = () =>
      this.read(numberKey(builder, builder.emitBinary("f64.sub", this.length(), number(builder, distance), F64)));
    return builder.emitIfElseValue(isBelow, own, other, this.elements.content, "else");
  }

  /** The index `distance` before the end of the vector, and whether the element is there. */
  protected fromEnd(distance: number) {
    const { builder } = this;
    const length = builder.emitVecLenI32(this.vector);
    const index = builder.emitBinary("i32.sub", length, word(builder, distance), I32);
    return { index, isBelow: builder.emitBinary("i32.lt_u", index, length, I32) };
  }

  /** What is under a key that is no index of the vector. */
  protected readAbsent(_key: ElementKey): IrValueId {
    return this.elements.hole();
  }

  /** The element at `index`, which the vector has at any time. */
  readPresent(index: number): IrValueId {
    return this.get(word(this.builder, index));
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

  /** How many elements the vector has. */
  vectorLength(): IrValueId {
    return this.builder.emitVecLen(this.vector);
  }

  length(): IrValueId {
    return this.vectorLength();
  }

  /** The array with what the vector does not have, or undefined. */
  others(): IrValueId {
    return this.builder.emitDynUndefined();
  }
}

/** The vector, and the second array or null: every index that the vector could hold is only there. */
export class GrowingArray extends ProvenArray {
  constructor(
    builder: IrFunctionBuilder,
    protected readonly array: IrValueId,
    elements: ArrayElements,
    private readonly isDense: boolean,
  ) {
    super(builder, builder.emitClassGet(array, ELEMENTS_SLOT, irVec(elements.type)), elements);
  }

  /** (#9888) What `made` gives for a new vector of the elements in the range, or `other` where they are not all in this. */
  part({ start, end }: ElementRange, made: (vector: IrValueId) => IrValueId, other: () => IrValueId): IrValueId {
    const { builder, vector } = this;
    const { type } = this.elements;
    const slice = irIntrinsicFuncRef(irVecOperationSymbol("slice", type));
    const own = () =>
      made(builder.emitCall(slice, [vector, asWord(builder, start), asWord(builder, end)], irVec(type))!);
    const isLonger = builder.emitBinary("f64.gt", end, builder.emitVecLen(vector), I32);
    return builder.emitIfElseValue(this.lacksElements(isLonger), other, own, irDynamic(), "then");
  }

  /** (#10764) Stores the `count` elements of `from` behind the first `start`, which the length has room for already. */
  store(from: GrowingArray, start: IrValueId, count: IrValueId, oneByOne: () => void): void {
    const { builder, vector } = this;
    const { type } = this.elements;
    const isLonger = builder.emitBinary("f64.gt", count, builder.emitVecLen(from.vector), I32);
    const lacksSome = builder.emitBinary("i32.or", from.lacksElements(isLonger), this.#hasOthers(), I32);
    const all = () => {
      const before = asWord(builder, start);
      placeLoop(builder, word(builder, 0), asWord(builder, count), (place) => {
        const element = builder.emitVecGet(from.vector, place, type, IN_BOUNDS);
        builder.emitVecSet(vector, builder.emitBinary("i32.add", before, place, I32), element, IN_BOUNDS);
      });
    };
    when(builder, lacksSome, oneByOne, all, "then");
  }

  /** Whether `isLonger` holds or the vector does not have all elements below its length. */
  protected lacksElements(isLonger: IrValueId): IrValueId {
    return isLonger;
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
    return builder.emitIfElseValue(builder.emitRefIsNull(others), none, present, type, "else");
  }

  override others(): IrValueId {
    return this.#ofOthers(
      irDynamic(),
      (others) => others,
      () => super.others(),
    );
  }

  /** The second array, made for the first key that needs it. */
  #madeOthers(): IrValueId {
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

  /** Stores under an index that the vector has. */
  protected set(index: IrValueId, content: IrValueId): void {
    this.builder.emitVecSet(this.vector, index, this.elements.stored(content), IN_BOUNDS);
  }

  /** The same for any index below `VECTOR_LIMIT`, or for the one behind the last. */
  protected put(index: IrValueId, content: IrValueId, isNext = false): void {
    (isNext ? storeElement : setElement)(this.builder, this.elements, this.vector, index, content);
  }

  /** Empties the elements from `start` to `end`, the length of the vector. */
  protected clear(start: IrValueId, end: IrValueId): void {
    clearElements(this.builder, this.elements, this.vector, start, end);
  }

  /** Stores under an index of the source below a length that the array has for certain. */
  writePresent(index: number, content: IrValueId): void {
    this.set(word(this.builder, index), content);
  }

  write({ number: key, generic }: ElementKey, content: IrValueId): void {
    const { builder, elements } = this;
    const { index, isBelow } = this.present(key);
    const other = () => void builder.emitDynMemberSet(this.#madeOthers(), generic(), elements.from(content), false);
    const absent = () => {
      const next = indexBelow(builder, key, (at) => {
        const isInLimit = builder.emitBinary("i32.lt_u", at, word(builder, VECTOR_LIMIT), I32);
        if (!this.isDense) return isInLimit;
        const isNext = builder.emitBinary("i32.eq", at, builder.emitVecLenI32(this.vector), I32);
        return builder.emitBinary("i32.and", isInLimit, isNext, I32);
      });
      when(builder, next.isBelow, () => this.put(next.index, content), other);
    };
    when(builder, isBelow, () => this.set(index, content), absent, "else");
  }

  protected override fromEnd(distance: number) {
    const { index, isBelow } = super.fromEnd(distance);
    const isAlone = this.builder.emitRefIsNull(this.#readOthers());
    return { index, isBelow: this.builder.emitBinary("i32.and", isBelow, isAlone, I32) };
  }

  override length(): IrValueId {
    const { builder } = this;
    const length = builder.emitUnary("f64.convert_i32_s", builder.emitVecLenI32(this.vector), F64);
    return this.#ofOthers(
      F64,
      (others) => {
        // One call, and not the code that a dynamic read has at its place: a function around it can then be inlined.
        const get = irIntrinsicFuncRef("js.object.get");
        const given = unboxed(builder, builder.emitCall(get, [others, lengthKey(builder), others], irDynamic())!, F64);
        // A length is a uint32, so its 32 low bits as one are the same number. It tells the range analysis that (#9400).
        const bits = builder.emitUnary("i32.wrap_i64", builder.emitUnary("i64.trunc_f64_s", given, I64), I32);
        const other = builder.emitBinary("js.shr_u", bits, word(builder, 0), F64);
        return builder.emitSelect(builder.emitBinary("f64.gt", other, length, I32), other, length, F64);
      },
      () => length,
    );
  }

  /** The [[Set]] of `length`, a number. The second array throws for one that is no length. */
  setLength(length: IrValueId): void {
    const { builder, elements } = this;
    const longest = this.isDense ? builder.emitVecLenI32(this.vector) : word(builder, VECTOR_LIMIT);
    const { index, isBelow } = lengthInVector(builder, length, longest);
    const inOthers = () =>
      void builder.emitDynMemberSet(this.#madeOthers(), lengthKey(builder), boxed(builder, length), false);
    const own = () => {
      const before = builder.emitVecLenI32(this.vector);
      const last = () => builder.emitBinary("i32.sub", index, word(builder, 1), I32);
      const grow = () =>
        when(builder, builder.emitBinary("i32.gt_u", index, before, I32), () => this.put(last(), elements.hole()));
      const shorten = () => {
        this.clear(index, before);
        builder.emitVecSetLength(this.vector, index);
      };
      when(builder, builder.emitBinary("i32.lt_u", index, before, I32), shorten, grow);
      when(builder, this.#hasOthers(), inOthers);
    };
    when(builder, isBelow, own, inOthers);
  }

  /** Appends the elements, and gives the length. */
  push(contents: readonly IrValueId[]): IrValueId {
    const { builder } = this;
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
      contents.forEach((content, index) => this.put(index ? after(index) : length, content, true));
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
      this.set(last, blankContent(elements));
      builder.emitVecSetLength(this.vector, last);
      return content;
    };
    const isEmpty = builder.emitUnary("i32.eqz", builder.emitVecLenI32(this.vector), I32);
    const isSlow = builder.emitBinary("i32.or", isEmpty, this.#hasOthers(), I32);
    return builder.emitIfElseValue(isSlow, slowly, quickly, elements.content);
  }
}
