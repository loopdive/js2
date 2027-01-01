// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9115, #9151) The accesses of proven arrays and the calls of their methods, site by site (`proven-array-forms.ts`). */
import { holdsNumber } from "../analysis/object-flow/sealed-layouts.js";
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import { irDynamic } from "../core/types.js";
import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { isDeleteOperand, isStoreTarget, stripParens } from "../../shared/binding-writes.js";
import { isSearching, isVisiting } from "../analysis/object-flow/array-methods.js";
import { i32LiteralValue } from "../analysis/i32-slots.js";
import { binary, propertyRead } from "../analysis/property-patterns.js";
import { irBool } from "../numeric/boolean-brand.js";
import { throwUnlessInstance } from "./present-values.js";
import { visitArray } from "./proven-array-callbacks.js";
import { concatArrays, sliceArray } from "./proven-array-copies.js";
import { fillArray, reverseArray } from "./proven-array-changes.js";
import { arrayElements } from "./proven-array-elements.js";
import { growingArray, provenArray } from "./proven-array-views.js";
import { elementKey, isNumberAlone, lengthKey, number } from "./proven-array-keys.js";
import { searchArray } from "./proven-array-searches.js";
import { sortArray } from "./proven-array-sort.js";
import { joinTexts } from "./proven-array-texts.js";
import { receiverOf, type SealedCallSource } from "./sealed-calls.js";
import type { SealedArray, SealedArrays, SealedView } from "./sealed-facts.js";
import type { MemberSite } from "./sealed-members.js";
import type { SealedShapes } from "./sealed-shapes.js";
import { boxed, nullishTest, numberOf } from "./sealed-values.js";

/** An immediately indexed literal with a proven numeric key. Its only possible
 * answers are the literal strings themselves and undefined. No vector escapes. */
export function readStringChoice(
  access: ts.ElementAccessExpression,
  builder: IrFunctionBuilder,
  facts: SealedView,
  source: Pick<SealedCallSource, "value">,
): IrValueId | undefined {
  const { expression, argumentExpression } = access;
  const { arrays } = facts;
  if (!ts.isArrayLiteralExpression(expression) || !arrays.accesses.has(access) || !arrays.madeAt(expression)) return;
  const { elements } = expression;
  if (!elements.length || elements.length > 4 || !elements.every(ts.isStringLiteralLike) || forcesMiss()) return;
  const type = facts.typeOf(argumentExpression);
  if (type.nullable !== "never" || !holdsNumber(type)) return;
  const index = numberOf(builder, source.value(argumentExpression), false);
  const select = (i: number): IrValueId =>
    i === elements.length
      ? builder.emitDynUndefined()
      : builder.emitIfElseValue(
          builder.emitBinary("f64.eq", index, number(builder, i), irBool()),
          () => source.value(elements[i]!),
          () => select(i + 1),
          irDynamic(),
        );
  return select(0);
}

/** The index that the access spells, or (#9495) that a part of a pattern has by its place; -1 for any other. */
function spelledIndex(access: ts.Node): number {
  if (ts.isBindingElement(access)) return (access.parent.elements as ts.NodeArray<ts.Node>).indexOf(access);
  return ts.isElementAccessExpression(access) ? (i32LiteralValue(access.argumentExpression) ?? -1) : -1;
}

/** An access where every value besides null and undefined is such an array: `a[key]`, or `a.length`. */
export class ProvenArrayMember implements MemberSite {
  readonly #isLength: boolean;
  /** The index that the access spells, where the array has it at any time. */
  readonly #presentIndex: number | undefined;
  /** (#9698) How far before the end the element is that a read of `a[a.length - n]` finds. */
  readonly #fromEnd: number | undefined;

  constructor(
    access: ts.Node,
    private readonly array: SealedArray,
    private readonly shapes: SealedShapes,
    isSlotRead: (access: ts.Node) => boolean,
  ) {
    this.#isLength = ts.isPropertyAccessExpression(access);
    const index = spelledIndex(access);
    this.#presentIndex = index >= 0 && index < array.leastLength ? index : undefined;
    this.#fromEnd = ts.isElementAccessExpression(access) ? distanceFromEnd(access, isSlotRead) : undefined;
  }

  get knowsKey(): boolean {
    return this.#fromEnd !== undefined;
  }

  /** The array, once `generic`, which throws for null and undefined, has seen those. */
  #arrayAt = (builder: IrFunctionBuilder, receiver: IrValueId, generic: () => void): IrValueId =>
    this.array.mayBeNullish
      ? throwUnlessInstance(builder, receiver, this.shapes.arrayOf(this.array), generic)
      : receiver;

  /** Null stays what it is, and does not become 0. */
  #genericKey(builder: IrFunctionBuilder, key: IrValueId | undefined): IrValueId {
    // `a[a.length - 1]` looks for the length first.
    if (this.#isLength || this.knowsKey) return lengthKey(builder);
    return isNumberAlone(builder, key!) ? elementKey(builder, key!).generic() : boxed(builder, key!);
  }

  read(builder: IrFunctionBuilder, receiver: IrValueId, key?: IrValueId): IrValueId {
    const present = this.#arrayAt(
      builder,
      receiver,
      () => void builder.emitDynMemberGet(receiver, this.#genericKey(builder, key)),
    );
    const array = provenArray(builder, present, this.array, this.shapes);
    if (this.#isLength) return array.length();
    const { elements } = array;
    if (this.#presentIndex !== undefined) return elements.from(array.readPresent(this.#presentIndex));
    if (this.#fromEnd !== undefined) return elements.from(array.readFromEnd(this.#fromEnd));
    const own = () => array.read(elementKey(builder, key!));
    if (isNumberAlone(builder, key!) || builder.numberContent(key!) !== undefined) return elements.from(own());
    // Nothing is stored under null.
    const isNull = nullishTest(builder, key!) ?? builder.emitTagTest(key!, JS_TAG_IDS.Null);
    return elements.from(builder.emitIfElseValue(isNull, elements.hole, own, elements.content));
  }

  readDynamic(builder: IrFunctionBuilder, receiver: IrValueId, key?: IrValueId): IrValueId {
    return boxed(builder, this.read(builder, receiver, key));
  }

  write(builder: IrFunctionBuilder, receiver: IrValueId, value: IrValueId, sloppy: boolean, key?: IrValueId): void {
    const present = this.#arrayAt(builder, receiver, () =>
      builder.emitDynMemberSet(receiver, this.#genericKey(builder, key), boxed(builder, value), sloppy),
    );
    const array = growingArray(builder, present, this.array, this.shapes);
    if (this.#isLength) {
      array.setLength(numberOf(builder, value, false));
      return;
    }
    const content = array.elements.into(value);
    if (this.#presentIndex !== undefined) array.writePresent(this.#presentIndex, content);
    else array.write(elementKey(builder, key!), content);
  }
}

/** The `n` of `a[a.length - n]`, a read that evaluates nothing between the two times it finds the array. */
function distanceFromEnd(
  access: ts.ElementAccessExpression,
  isSlotRead: (access: ts.Node) => boolean,
): number | undefined {
  const difference = binary(access.argumentExpression, ts.SyntaxKind.MinusToken);
  const length = propertyRead(difference?.left);
  const distance = (difference && i32LiteralValue(difference.right)) ?? 0;
  const isSame = (one: ts.Expression, other: ts.Expression): boolean => {
    if (ts.isIdentifier(one)) return ts.isIdentifier(other) && one.text === other.text;
    if (one.kind === ts.SyntaxKind.ThisKeyword) return other.kind === one.kind;
    const [read, again] = [propertyRead(one), propertyRead(other)];
    return read !== undefined && read.key === again?.key && isSlotRead(one) && isSame(read.owner, again.owner);
  };
  const isOwnEnd = length?.key === "length" && distance > 0 && isSame(stripParens(access.expression), length.owner);
  return isOwnEnd && !isStoreTarget(access) && !isDeleteOperand(access) ? distance : undefined;
}

/** The call of a method on such an array, or undefined where it is another call. */
export function lowerArrayCall(
  call: ts.CallExpression,
  builder: IrFunctionBuilder,
  arrays: SealedArrays,
  shapes: SealedShapes,
  source: SealedCallSource,
): IrValueId | undefined {
  const known = arrays.calls.get(call);
  if (!known) return undefined;
  const access = call.expression as ts.PropertyAccessExpression;
  const receiver = receiverOf(access, known, shapes.arrayOf(known), builder, source);
  const { method } = known;
  if (isVisiting(method)) return visitArray(call, method, builder, receiver, known, shapes, source);
  if (isSearching(method)) return searchArray(call, method, builder, receiver, known, shapes, source);
  if (method === "concat") return concatArrays(call, builder, receiver, known, arrays, shapes, source);
  if (method === "join") return joinTexts(call, builder, receiver, known, shapes, source);
  if (method === "fill") return fillArray(call, builder, receiver, known, shapes, source);
  if (method === "reverse") return reverseArray(builder, receiver, known, shapes);
  if (method === "sort") return sortArray(call, builder, receiver, known, shapes, source);
  if (method === "slice") return sliceArray(call, builder, receiver, known, shapes, source);
  const elements = arrayElements(builder, known, shapes);
  const given = call.arguments.map((argument) => elements.into(source.value(argument)));
  const array = growingArray(builder, receiver, known, shapes, elements);
  return method === "push" ? array.push(given) : elements.from(array.pop());
}
