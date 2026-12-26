// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9115, #9151) The accesses of proven arrays and the calls of their methods, site by site (`proven-array-forms.ts`). */
import ts from "typescript";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { i32LiteralValue } from "../analysis/i32-slots.js";
import { throwIfNullish } from "./present-values.js";
import { arrayElements } from "./proven-array-elements.js";
import { growingArray, provenArray } from "./proven-array-forms.js";
import { elementKey, isNumberAlone, lengthKey } from "./proven-array-keys.js";
import { receiverOf, type SealedCallSource } from "./sealed-calls.js";
import type { SealedArray, SealedArrays } from "./sealed-facts.js";
import type { Access } from "./sealed-places.js";
import type { MemberSite } from "./sealed-members.js";
import type { SealedShapes } from "./sealed-shapes.js";
import { boxed, nullishTest, numberOf } from "./sealed-values.js";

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
    const index = ts.isElementAccessExpression(access) ? (i32LiteralValue(access.argumentExpression) ?? -1) : -1;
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

/** `arrays` without those that are number vectors (#8369): these have accesses, calls and makers of their own. */
export function besideVectors(arrays: SealedArrays, isVector: (array: ts.Expression) => boolean): SealedArrays {
  const others = <N extends ts.Node, V>(sites: ReadonlyMap<N, V>, arrayOf: (site: N) => ts.Expression) =>
    new Map([...sites].filter(([site]) => !isVector(arrayOf(site))));
  return {
    exist: arrays.exist,
    madeAt: (node) => (isVector(node) ? undefined : arrays.madeAt(node)),
    accesses: others(arrays.accesses, (access) => (access as Access).expression),
    calls: others(arrays.calls, ({ expression }) => (expression as Access).expression),
  };
}

/** The call of a method on such an array, or undefined where it is another call. */
export function lowerArrayCall(
  call: ts.CallExpression,
  builder: IrFunctionBuilder,
  { calls }: SealedArrays,
  shapes: SealedShapes,
  source: SealedCallSource,
): IrValueId | undefined {
  const known = calls.get(call);
  if (!known) return undefined;
  const receiver = receiverOf(call.expression as ts.PropertyAccessExpression, known, builder, source);
  const elements = arrayElements(builder, known, shapes);
  const given = call.arguments.map((argument) => elements.into(source.value(argument)));
  const array = growingArray(builder, receiver, known, shapes, elements);
  return known.method === "push" ? array.push(given) : elements.from(array.pop());
}
