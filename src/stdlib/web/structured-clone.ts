// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9703) `structuredClone` (HTML Standard §2.7). An object is told by its class: one that only inherits from
 * `Map.prototype` counts as a Map.
 */
import {
  attachedBytes,
  bufferLike,
  defineHidden,
  defineMember,
  ERROR_MEMBERS,
  MOVE,
  errorOf,
  errorParts,
  cloneKindOf,
  isMovable,
  KEPT,
  type Movable,
  type NewerBuffer,
  refuse,
  transferable,
  viewKind,
  viewOn,
} from "./cloneable.js";
import { DOMException } from "./dom-exception.js";
import { argumentCount, globalValue, isObject } from "./values.js";

/** The clones so far, by what they were made from: an object that is met again has one clone. */
type Clones = Map<unknown, unknown>;

function cloneOf(value: unknown, clones: Clones): unknown {
  if (!isObject(value)) return typeof value === "symbol" ? refuse(value) : value;
  if (clones.has(value)) return clones.get(value);
  const remember = <T>(clone: T): T => {
    clones.set(value, clone);
    return clone;
  };
  switch (cloneKindOf(value)) {
    case "Array":
      return copyMembers(value, remember(new Array((value as unknown[]).length)), clones);
    case "Map":
      return cloneMap(value as Map<unknown, unknown>, remember(new Map()), clones);
    case "Set":
      return cloneSet(value as Set<unknown>, remember(new Set()), clones);
    case "Date":
      return remember(new Date((value as Date).getTime()));
    case "RegExp":
      return remember(new RegExp((value as RegExp).source, (value as RegExp).flags));
    case "Error":
      return cloneError(value as Error, remember, clones);
    case "ArrayBuffer":
      return remember(bufferLike(value as NewerBuffer, attachedBytes(value as NewerBuffer)));
    case "SharedArrayBuffer":
      // Its clone would have to share the memory.
      return refuse(value);
    case "View":
      return remember(cloneView(value as Uint8Array, clones));
    case "Wrapper":
      return remember(Object(value.valueOf()) as object);
    case "Object":
      return copyMembers(value, remember({}), clones);
  }
}

function copyMembers(from: object, to: object, clones: Clones): object {
  for (const key of Object.keys(from)) {
    // A getter that ran before may have deleted it.
    if (Object.hasOwn(from, key)) defineMember(to, key, cloneOf((from as Record<string, unknown>)[key], clones));
  }
  return to;
}

function cloneMap(from: ReadonlyMap<unknown, unknown>, to: Map<unknown, unknown>, clones: Clones): object {
  for (const [key, value] of [...from]) to.set(cloneOf(key, clones), cloneOf(value, clones));
  return to;
}

function cloneSet(from: ReadonlySet<unknown>, to: Set<unknown>, clones: Clones): object {
  for (const value of [...from]) to.add(cloneOf(value, clones));
  return to;
}

function cloneError(from: Error, remember: <T>(clone: T) => T, clones: Clones): object {
  const { name, message } = errorParts(from);
  const clone = remember(errorOf(name, message));
  for (const key of ERROR_MEMBERS)
    if (Object.hasOwn(from, key))
      defineHidden(clone, key, cloneOf((from as unknown as Record<string, unknown>)[key], clones));
  return clone;
}

function cloneView(from: Uint8Array, clones: Clones): object {
  return viewOn(viewKind(from), cloneOf(from.buffer, clones), from.byteOffset, from.length ?? from.byteLength);
}

/** What the caller gives away. */
export function transferOf(options: unknown): Iterable<unknown> {
  if (options === undefined || options === null) return [];
  if (!isObject(options)) throw new TypeError("The options of a structured clone are no object");
  return (options as { readonly transfer?: Iterable<unknown> }).transfer ?? [];
}

export interface Clone {
  readonly value: unknown;
  /** The objects that moved, in the order of the list. */
  readonly moved: readonly object[];
}

/** The clone of `value` for somebody who also gets the objects of the list `transfer`. */
export function cloneGiving(value: unknown, transfer: Iterable<unknown>): Clone {
  const moves = new Map<Movable, ReturnType<Movable[typeof MOVE]>>();
  const others: unknown[] = [];
  for (const item of transfer) {
    if (isObject(item) && KEPT.fromTransfer.has(item))
      throw new DOMException("Cannot transfer object of unsupported type.", "DataCloneError");
    if (isMovable(item) && !moves.has(item)) moves.set(item, item[MOVE]());
    else others.push(item);
  }
  const buffers = transferable(others);
  const clone = cloneOf(value, new Map([...moves].map(([from, { moved }]) => [from, moved])));
  // The clone has the bytes by now; an error above leaves all as it was.
  for (const buffer of buffers) buffer.transfer();
  for (const { finish } of moves.values()) finish();
  return { value: clone, moved: [...moves.values()].map(({ moved }) => moved) };
}

function structuredClone(value: unknown, options: unknown = undefined): unknown {
  argumentCount(arguments, 1, 'The "value" argument must be specified');
  return cloneGiving(value, transferOf(options)).value;
}

Object.defineProperty(globalThis, "structuredClone", globalValue(structuredClone));
