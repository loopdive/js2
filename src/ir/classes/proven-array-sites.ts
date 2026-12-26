// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9115, #9151) The accesses of proven arrays and the calls of their methods, site by site (`proven-array-forms.ts`). */
import ts from "typescript";
import type { IrFunctionBuilder } from "../builder.js";
import { type ElementsByIndex, indexLoop } from "../arrays/place-loops.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import type { IrValueId } from "../core/nodes.js";
import { irDynamic } from "../core/types.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { IR_DYN_FOR_OF_ARRAY } from "../../shared/contracts/dynamic-for-of-helper.js";
import { i32LiteralValue } from "../analysis/i32-slots.js";
import { emitNullishTest } from "../control-flow/logical-select.js";
import { irBool } from "../numeric/boolean-brand.js";
import { throwIfNullish } from "./present-values.js";
import { arrayElements } from "./proven-array-elements.js";
import { arrayToFill } from "./proven-array-making.js";
import { growingArray, provenArray } from "./proven-array-forms.js";
import { elementKey, isNumberAlone, lengthKey, numberKey } from "./proven-array-keys.js";
import { receiverOf, type SealedCallSource } from "./sealed-calls.js";
import type { SealedArray, SealedArrayCall, SealedArrays } from "./sealed-facts.js";
import type { MemberSite } from "./sealed-members.js";
import type { SealedShapes } from "./sealed-shapes.js";
import { boxed, nullishTest, numberOf } from "./sealed-values.js";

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

  constructor(
    access: ts.Node,
    private readonly array: SealedArray,
    private readonly shapes: SealedShapes,
  ) {
    this.#isLength = ts.isPropertyAccessExpression(access);
    const index = spelledIndex(access);
    this.#presentIndex = index >= 0 && index < array.leastLength ? index : undefined;
  }

  /** The array, once `generic`, which throws for null and undefined, has seen those. */
  #arrayAt = (builder: IrFunctionBuilder, receiver: IrValueId, generic: () => void): IrValueId =>
    this.array.mayBeNullish ? throwIfNullish(builder, receiver, generic) : receiver;

  /** Null stays what it is, and does not become 0. */
  #genericKey(builder: IrFunctionBuilder, key: IrValueId | undefined): IrValueId {
    if (this.#isLength) return lengthKey(builder);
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

/** (#9848) What a loop over the array reads, which is null or undefined only where `for-of` throws. */
export function provenElements(
  builder: IrFunctionBuilder,
  iterated: IrValueId,
  known: SealedArray,
  shapes: SealedShapes,
): ElementsByIndex {
  const iterate = () => void builder.emitCall(irRuntimeFuncRef(IR_DYN_FOR_OF_ARRAY), [iterated], irDynamic());
  const present = known.mayBeNullish ? throwIfNullish(builder, iterated, iterate) : iterated;
  const array = provenArray(builder, present, known, shapes);
  return {
    length: () => array.length(),
    at: (index) => array.elements.from(array.read(numberKey(builder, index))),
  };
}

/** (#9872) `Array.isArray` of such an array, or of null or undefined. */
export function lowerArrayTest(
  call: ts.CallExpression,
  builder: IrFunctionBuilder,
  { tests }: SealedArrays,
  { value }: SealedCallSource,
): IrValueId | undefined {
  const known = tests.get(call);
  if (!known) return undefined;
  const asked = value(call.arguments[0]!);
  const yes = () => builder.emitConst({ kind: "bool", value: true }, irBool());
  return known.mayBeNullish ? builder.emitUnary("i32.eqz", emitNullishTest(builder, asked), irBool()) : yes();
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
  const receiver = receiverOf(call.expression as ts.PropertyAccessExpression, known, builder, source);
  if (known.method === "map") return mapArray(call, builder, receiver, known, shapes, source);
  const elements = arrayElements(builder, known, shapes);
  const given = call.arguments.map((argument) => elements.into(source.value(argument)));
  const array = growingArray(builder, receiver, known, shapes, elements);
  return known.method === "push" ? array.push(given) : elements.from(array.pop());
}

/** (#9848) `map`, which makes a proven array or an ordinary one. The one it runs on keeps its length or gets longer. */
function mapArray(
  call: ts.CallExpression,
  builder: IrFunctionBuilder,
  receiver: IrValueId,
  known: SealedArrayCall,
  shapes: SealedShapes,
  source: SealedCallSource,
): IrValueId {
  const array = provenArray(builder, receiver, known, shapes);
  const callback = source.value(call.arguments[0]!);
  const length = array.length();
  const made = arrayToFill(builder, known.made, shapes, length);
  indexLoop(builder, length, (index) => {
    const element = array.elements.from(array.read(numberKey(builder, index)));
    const given = [boxed(builder, element), boxed(builder, index), receiver];
    made.store(index, source.callFunction(callback, given));
  });
  return made.value;
}
