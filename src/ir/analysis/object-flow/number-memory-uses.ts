// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10028) Which typed arrays are only memory of numbers: what makes them, and which uses such memory answers besides
// those that every array of `proven-arrays.ts` does.
import type ts from "typescript";
import { isDeleteOperand, isStoreTarget, outermostParenthesized } from "../../../shared/binding-writes.js";
import { ts as api } from "../../../ts-api.js";
import { arrayWrite, copyTarget } from "../../arrays/typed-array-uses.js";
import type { NumberBufferElement } from "../../core/number-buffers.js";
import {
  allocationIn,
  isTable,
  isView,
  MAX_TABLE_LENGTH,
  TYPED_ARRAYS,
} from "../../dynamic/number-memory-allocations.js";
import { isDiscardedValue } from "../i32-slots.js";
import { isNumberCompoundAssignOperator } from "../operand-admissibility.js";
import { keepsTypedArrayMembers } from "./array-prototypes.js";
import { isCallee, isNumberOrHole, isPlainStore } from "./array-uses.js";
import { type MemoryQuestion, questionOf } from "./memory-questions.js";
import type { Access } from "./source-index.js";
import { onlyBuiltIn, spelledBuiltIn } from "./only-built-in.js";
import type { KnownTypes } from "./known-types.js";
import { isNullish, type Known, objectsOf, onlyHolds, type Type } from "./known.js";
import type { AbstractObject } from "./objects.js";

/** What the file does with typed arrays. */
export class NumberMemoryUses {
  /** The two arrays of each `set` statement. */
  readonly copies: (readonly [target: Known, source: Known])[] = [];
  /** (#10800) The typed array of each `new Float32Array(list)`, and the list. */
  readonly lists: (readonly [made: Known, list: Known])[] = [];
  /** (#10800) Those of which some use needs more than the memory itself. */
  readonly asked = new Set<AbstractObject>();
  /** Numeric keys, even out of bounds, never consult a typed array's prototype. */
  readonly #named = new Set<AbstractObject>();
  /** Arrays of which a missing element is the key of a store, or of a read. It names the property "undefined". */
  readonly #stored = new Set<AbstractObject>();
  readonly #read = new Set<AbstractObject>();

  constructor(
    private readonly known: KnownTypes,
    private readonly isVector: (allocation: ts.NewExpression) => boolean,
    /** Whether iterating an array reads one index after the other and runs no other code. */
    private readonly iteratesByIndex: boolean,
  ) {}

  /** What the elements are of the typed array that `allocation` makes, from a length, a literal or a list of numbers. */
  madeAt(allocation: ts.NewExpression): NumberBufferElement | undefined {
    const { allocator, source } = allocationIn(allocation) ?? {};
    const elements = allocator && TYPED_ARRAYS.get(allocator.text)?.[0];
    if (!elements || !source || isView(source) || this.isVector(allocation)) return undefined;
    if (spelledBuiltIn(allocator, this.known) !== allocator.text) return undefined;
    const isMade = isTable(source)
      ? this.iteratesByIndex && source.elements.length <= MAX_TABLE_LENGTH && source.elements.every(this.#isNumeric)
      : this.#isNumeric(source) || this.#isList(source);
    return isMade ? elements : undefined;
  }

  /** (#10800) Whether every value is an array, or another built-in list, of numbers. */
  #isList(source: ts.Expression): boolean {
    const isList = (type: Type): boolean => {
      if (typeof type === "string" || type.isBuiltIn || type.isTypedArray || !type.isIterable) return false;
      const { types, open } = type.indexed();
      return !open && [...types].every(isNumberOrHole);
    };
    return this.iteratesByIndex && onlyHolds(this.known.expression(source), isList);
  }

  /** Whether `node` is the list of which a typed array is made, and no literal, whose numbers it takes by themselves. */
  isListed(node: ts.Expression, list: Known): boolean {
    const { parent } = node;
    if (!api.isNewExpression(parent) || parent.expression === node || isTable(node)) return false;
    if (!this.madeAt(parent)) return false;
    const made = this.known.expression(parent);
    this.#ask(made);
    this.#name(made);
    this.lists.push([made, list]);
    return true;
  }

  #isNumeric = (value: ts.Expression): boolean => {
    const { types, open } = this.known.expression(value);
    return !open && !api.isSpreadElement(value) && !api.isOmittedExpression(value) && [...types].every(isNumberOrHole);
  };

  /** A missing key can read an earlier store or find an inherited property. */
  needsProperties(array: AbstractObject): boolean {
    return (
      (this.#stored.has(array) && this.#read.has(array)) ||
      (this.#named.has(array) && !keepsTypedArrayMembers(this.known.flow, array.name))
    );
  }

  /**
   * Whether memory answers what is done with `node`, whose value it is: an access, a question, a `fill`
   * anywhere or a `set` statement.
   */
  isAnswered(node: ts.Expression, value: Known): boolean {
    const { parent } = node;
    const question = questionOf(node, this.known);
    if (question) return this.#isQuestionAnswered(question, value);
    if (api.isElementAccessExpression(parent))
      return parent.expression === node && isOrdinary(parent) && this.#isElement(parent, value);
    const isAccess = api.isPropertyAccessExpression(parent);
    if (!isAccess && !copyTarget(node)) return false;
    this.#name(value);
    if (!isAccess) return this.#isWrite(parent);
    if (!isOrdinary(parent)) return false;
    return isCallee(parent) ? this.#isWrite(parent.parent) : parent.name.text === "length" && !isStoreTarget(parent);
  }

  #ask = (arrays: Known): void => objectsOf(arrays).forEach((array) => this.asked.add(array));
  #name = (arrays: Known): void => objectsOf(arrays).forEach((array) => this.#named.add(array));

  #isQuestionAnswered(question: MemoryQuestion, value: Known): boolean {
    this.#ask(value);
    if (question !== "isArray") this.#name(value);
    return question !== "list" || this.iteratesByIndex;
  }

  #isElement(access: ts.ElementAccessExpression, array: Known): boolean {
    const key = access.argumentExpression;
    if (isCallee(access) || !this.#isNumeric(key)) return false;
    const { parent } = outermostParenthesized(access);
    const isStored = isStoreTarget(access);
    if (isStored && !(isPlainStore(access) && this.#storesNumber(parent))) return false;
    const { types } = this.known.expression(key);
    if (types.size > 0 && !types.has("undefined")) return true;
    // What an operator reads there goes nowhere but into the same property, unless the assignment is a value.
    const isRead = !isStored || !(isAssignment(parent) || isDiscardedValue(parent));
    for (const object of objectsOf(array)) {
      this.#named.add(object);
      if (isStored) this.#stored.add(object);
      if (isRead) this.#read.add(object);
    }
    return true;
  }

  #storesNumber(store: ts.Node): boolean {
    if (!api.isBinaryExpression(store)) return true;
    const isKnown = isAssignment(store) || isNumberCompoundAssignOperator(store.operatorToken.kind);
    return isKnown && this.#isNumeric(store.right);
  }

  /** Whether `call` is such a `fill` or `set` that runs the method of the language with numbers. */
  #isWrite(call: ts.Node): boolean {
    const write = arrayWrite(call);
    if (!write) return false;
    const { expression: callee, arguments: args } = call as ts.CallExpression;
    if (onlyBuiltIn(this.known.expression(callee)) !== `%TypedArray%.prototype.${write.method}`) return false;
    if (write.method === "fill") return args.every(this.#isNumeric);
    const source = this.known.expression(write.source);
    this.copies.push([this.known.expression(write.array), source]);
    return args.slice(1).every(this.#isNumeric) && ![...source.types].some(isNullish);
  }
}

const isAssignment = (node: ts.Node): boolean =>
  api.isBinaryExpression(node) && node.operatorToken.kind === api.SyntaxKind.EqualsToken;

const isOrdinary = (access: Access): boolean => !api.isOptionalChain(access) && !isDeleteOperand(access);
