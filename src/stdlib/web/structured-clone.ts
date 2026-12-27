// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9703) `structuredClone` (HTML Standard §2.7). An object is told by its class: one that only inherits from
 * `Map.prototype` counts as a Map.
 */
import { DOMException } from "./dom-exception.js";
import { argumentCount, globalValue, isObject } from "./values.js";

/** What ES2024 adds to an ArrayBuffer; the project's own library is older. */
interface NewerBuffer extends ArrayBuffer {
  readonly detached: boolean;
  readonly resizable: boolean;
  readonly maxByteLength: number;
  transfer(): ArrayBuffer;
}
type NewerBufferClass = new (length: number, options?: { readonly maxByteLength: number }) => ArrayBuffer;

/** The clones so far, by what they were made from: an object that is met again has one clone. */
type Clones = Map<unknown, unknown>;

const refusal = (what: string): DOMException => new DOMException(`${what} could not be cloned.`, "DataCloneError");

/** Of a SharedArrayBuffer, the clone would have to share the memory. */
const UNCLONABLE = [Promise, WeakMap, WeakSet, WeakRef, SharedArrayBuffer];
const WRAPPERS = [Boolean, Number, String, BigInt, Symbol];
const ERRORS = [EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError];

function cloneOf(value: unknown, clones: Clones): unknown {
  if (typeof value === "symbol" || typeof value === "function") throw refusal(String(value));
  if (!isObject(value)) return value;
  if (clones.has(value)) return clones.get(value);
  const remember = <T>(clone: T): T => {
    clones.set(value, clone);
    return clone;
  };
  if (Array.isArray(value)) return copyMembers(value, remember(new Array(value.length)), clones);
  if (value instanceof Map) return cloneMap(value, remember(new Map()), clones);
  if (value instanceof Set) return cloneSet(value, remember(new Set()), clones);
  if (value instanceof Date) return remember(new Date(value.getTime()));
  if (value instanceof RegExp) return remember(new RegExp(value.source, value.flags));
  if (value instanceof Error) return cloneError(value, remember, clones);
  if (value instanceof ArrayBuffer) return remember(cloneBuffer(value as NewerBuffer));
  if (ArrayBuffer.isView(value)) return remember(cloneView(value, clones));
  if (WRAPPERS.some((wrapper) => value instanceof wrapper)) return remember(cloneWrapper(value));
  if (UNCLONABLE.some((kind) => value instanceof kind)) throw refusal(`#<${value.constructor.name}>`);
  return copyMembers(value, remember({}), clones);
}

function copyMembers(from: object, to: object, clones: Clones): object {
  for (const key of Object.keys(from)) {
    // A getter that ran before may have deleted it.
    if (!Object.hasOwn(from, key)) continue;
    const value = cloneOf((from as Record<string, unknown>)[key], clones);
    Object.defineProperty(to, key, { value, writable: true, enumerable: true, configurable: true });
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
  if (from instanceof DOMException) return remember(new DOMException(from.message, from.name));
  const name = String(from.name);
  const message = Object.getOwnPropertyDescriptor(from, "message");
  const kind = ERRORS.find((error) => error.name === name) ?? Error;
  const clone = remember(message && "value" in message ? new kind(String(message.value)) : new kind());
  for (const key of ["stack", "cause"]) {
    if (!Object.hasOwn(from, key)) continue;
    const value = cloneOf((from as unknown as Record<string, unknown>)[key], clones);
    Object.defineProperty(clone, key, { value, writable: true, configurable: true });
  }
  return clone;
}

function cloneBuffer(from: NewerBuffer): ArrayBuffer {
  if (from.detached) throw refusal("An ArrayBuffer is detached and");
  const options = from.resizable ? { maxByteLength: from.maxByteLength } : undefined;
  // No `slice`, which would ask the program's own `constructor` for the class of the clone.
  const clone = new (ArrayBuffer as NewerBufferClass)(from.byteLength, options);
  new Uint8Array(clone).set(new Uint8Array(from));
  return clone;
}

type ViewClass = new (buffer: unknown, byteOffset: number, length: number) => object;

function cloneView(from: ArrayBufferView, clones: Clones): object {
  const buffer = cloneOf(from.buffer, clones);
  if (from instanceof DataView) return new DataView(buffer as ArrayBuffer, from.byteOffset, from.byteLength);
  const view = from as Uint8Array;
  const kind = (globalThis as unknown as Record<string, ViewClass>)[view[Symbol.toStringTag]]!;
  return new kind(buffer, view.byteOffset, view.length);
}

/** The object around the same primitive value. */
function cloneWrapper(from: object): object {
  const value = from.valueOf();
  if (typeof value === "symbol") throw refusal("Object(Symbol())");
  return Object(value) as object;
}

/** The ArrayBuffers that the caller gives away. */
function transferred(options: unknown): NewerBuffer[] {
  if (options === undefined || options === null) return [];
  if (!isObject(options)) throw new TypeError("The options of structuredClone are no object");
  const { transfer } = options as { readonly transfer?: Iterable<unknown> };
  const list = transfer === undefined ? [] : [...transfer];
  list.forEach((item, index) => {
    if (!(item instanceof ArrayBuffer) || (item as NewerBuffer).detached || list.indexOf(item) !== index)
      throw new DOMException("Value not transferable", "DataCloneError");
  });
  return list as NewerBuffer[];
}

function structuredClone(value: unknown, options: unknown = undefined): unknown {
  argumentCount(arguments, 1, 'The "value" argument must be specified');
  const given = transferred(options);
  const clone = cloneOf(value, new Map());
  // The clone has the bytes by now; an error above leaves the caller's buffers as they were.
  for (const buffer of given) buffer.transfer();
  return clone;
}

Object.defineProperty(globalThis, "structuredClone", globalValue(structuredClone));
