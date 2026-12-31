// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9999) Which parts of the realm the values of a program can need, where its text alone leaves the question open.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { isPrimitive, type Type } from "./known.js";
import type { KnownTypes } from "./known-types.js";
import type { AbstractObject } from "./objects.js";

export interface RealmNeeds {
  /** (#9943) Whether nothing ever runs this function, so that its body needs no code. */
  readonly neverRuns: (fn: ts.Node) => boolean;
  /** (#10730) Whether `node` stands in the body of such a function. The flow has no types there. */
  readonly isDeadCode: (node: ts.Node) => boolean;
  /** An unspelled key is read from the Object constructor or the global object. */
  readonly computedObjectStatic: boolean;
  /** {@link mayBeIterator}. */
  readonly mayBeIterator: (value: ts.Expression) => boolean;
  /** {@link mayInheritFromFunction}. */
  readonly mayInheritFromFunction: () => boolean;
}

/** `sourceFiles` can hold a library that the analysis has not seen, of which it answers what costs more. */
export const realmNeeds = (known: KnownTypes, sourceFiles: readonly ts.SourceFile[]): RealmNeeds => {
  const neverRuns = (fn: ts.Node): boolean => known.covers(fn) && !known.flow.functions.isEverReached(fn);
  const isDeadBody = (node: ts.Node): boolean =>
    node.parent &&
    api.isFunctionLike(node.parent) &&
    "body" in node.parent &&
    node.parent.body === node &&
    neverRuns(node.parent);
  return {
    neverRuns,
    isDeadCode: (node) => api.findAncestor(node, isDeadBody) !== undefined,
    computedObjectStatic: known.flow.builtIns.isFoundUnspelled("Object.keys"),
    mayBeIterator: mayBeIterator(known),
    mayInheritFromFunction: () => !sourceFiles.every(known.covers) || mayInheritFromFunction(known),
  };
};

/** Whether a type that is no primitive one is such an object, or one that is only known by a name. */
const mayBe =
  (isSuch: (object: AbstractObject) => boolean) =>
  (type: Type): boolean =>
    typeof type === "string" ? !isPrimitive(type) : isSuch(type);

const ITERATORS: ReadonlySet<unknown> = new Set(["Iterator", "Iterator.prototype"]);

/**
 * Whether the value of an expression may be an iterator, the constructor `Iterator` or an object that inherits from
 * either, so that a member read off it may be a method of theirs. Most programs name `map`, `filter` and `join` for
 * their arrays.
 */
function mayBeIterator({ flow, covers, expression }: KnownTypes): (value: ts.Expression) => boolean {
  const mayInherit = mayBe((object) =>
    [...object.chain()].some(({ origin, prototypes }) => ITERATORS.has(origin.at) || prototypes.open !== undefined),
  );
  return (value) => {
    if (!covers(value)) return true;
    // A literal in code that nothing reaches has no value.
    const isArray = api.isArrayLiteralExpression(value);
    const { types, open } = isArray ? flow.builtIns.prototype("Array") : expression(value);
    // Of `super` the analysis keeps no value.
    return types.size === 0 || open !== undefined || [...types].some(mayInherit);
  };
}

/**
 * Whether an object that is no function may have one as its prototype. A bundler's `__toESM` makes an object with the
 * prototype of a module's exports, which are a function in some modules only. What code makes that calls
 * `Object.create` without naming it, the analysis does not see.
 */
function mayInheritFromFunction({ flow }: KnownTypes): boolean {
  const isFunction = mayBe(({ code }) => code !== undefined);
  return (
    flow.builtIns.mayRunUnseen("Object", "create") ||
    [...flow.objects()].some(
      ({ code, prototypes }) => !code && (prototypes.open !== undefined || [...prototypes.types].some(isFunction)),
    )
  );
}
