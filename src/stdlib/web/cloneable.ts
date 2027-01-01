// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the structured clone of a value (HTML Standard §2.7) has to tell apart, for `structuredClone` and for messages. */
import { DOMException } from "./dom-exception.js";

/** What ES2024 adds to an ArrayBuffer; the project's own library is older. */
export interface NewerBuffer extends ArrayBuffer {
  readonly detached: boolean;
  readonly resizable: boolean;
  readonly maxByteLength: number;
  transfer(): ArrayBuffer;
}
type NewerBufferClass = new (length: number, options: { readonly maxByteLength: number }) => ArrayBuffer;

/** (#10867) The method of an object that has no clone, but can move to where a message goes (HTML Standard §2.7.2). */
export const MOVE = Symbol("move");
export interface Movable {
  /** What the other side gets, and what ends this object once the message is complete. */
  [MOVE](): { readonly moved: object; finish(): void };
}
export const isMovable = (value: unknown): value is Movable =>
  typeof value === "object" && value !== null && MOVE in value;

/** (#10925) Objects that the program took out of the clones and out of `transfer` lists (`node:worker_threads`). */
export const KEPT = { fromClones: new WeakSet<object>(), fromTransfer: new WeakSet<object>() };

/** Throws: `value` has no clone. */
export function refuse(value: unknown): never {
  const what = typeof value === "object" ? `#<${(value as object).constructor.name}>` : String(value);
  throw new DOMException(`${what} could not be cloned.`, "DataCloneError");
}

const CLASSES = [
  ["Map", Map],
  ["Set", Set],
  ["Date", Date],
  ["RegExp", RegExp],
  ["Error", Error],
  ["ArrayBuffer", ArrayBuffer],
  ["SharedArrayBuffer", SharedArrayBuffer],
] as const;
type Kind = "Array" | (typeof CLASSES)[number][0] | "View" | "Wrapper" | "Object";
const WRAPPERS = [Boolean, Number, String, BigInt];
const UNCLONABLE = [Promise, WeakMap, WeakSet, WeakRef, Symbol];

/** The kind of an object, by its class. It throws for one without a clone. */
export function cloneKindOf(value: object): Kind {
  if (Array.isArray(value)) return "Array";
  if (isMovable(value))
    throw new DOMException(
      "Object that needs transfer was found in message but not listed in transferList",
      "DataCloneError",
    );
  const known = CLASSES.find(([, kind]) => value instanceof kind);
  if (known) return known[0];
  if (ArrayBuffer.isView(value)) return "View";
  if (WRAPPERS.some((wrapper) => value instanceof wrapper)) return "Wrapper";
  if (KEPT.fromClones.has(value)) throw new DOMException("Cannot clone object of unsupported type.", "DataCloneError");
  return typeof value === "function" || UNCLONABLE.some((kind) => value instanceof kind) ? refuse(value) : "Object";
}

/** A property as an assignment makes one, whatever setter the prototype has. */
export function defineMember(target: object, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
}
export function defineHidden(target: object, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, writable: true, configurable: true });
}

const ERRORS = [EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError];
/** The own members that the clone of an error has besides its message. */
export const ERROR_MEMBERS = ["stack", "cause"];

export function errorParts(error: Error): { readonly name: string; readonly message: string | undefined } {
  if (error instanceof DOMException) return { name: `DOM ${error.name}`, message: error.message };
  const message = Object.getOwnPropertyDescriptor(error, "message");
  return {
    name: String(error.name),
    message: message && "value" in message ? String(message.value) : undefined,
  };
}

/** The error of {@link errorParts}. A name that no class of the language has gives an Error. */
export function errorOf(name: string, message: string | undefined): Error {
  if (name.startsWith("DOM ")) return new DOMException(message, name.slice(4));
  const kind = ERRORS.find((error) => error.name === name) ?? Error;
  return message === undefined ? new kind() : new kind(message);
}

/** The bytes of a buffer that nobody has given away. */
export function attachedBytes(buffer: NewerBuffer): Uint8Array {
  if (buffer.detached) throw new DOMException("An ArrayBuffer is detached and could not be cloned.", "DataCloneError");
  return new Uint8Array(buffer);
}

/** A buffer with the `bytes`, that can grow as `from` can. */
export function bufferLike(from: Pick<NewerBuffer, "resizable" | "maxByteLength">, bytes: Uint8Array): ArrayBuffer {
  const buffer = from.resizable
    ? new (ArrayBuffer as NewerBufferClass)(bytes.length, { maxByteLength: from.maxByteLength })
    : new ArrayBuffer(bytes.length);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

/** ES2025; the project's own library is older. */
declare const Float16Array: unknown;

type ViewClass = new (buffer: unknown, byteOffset: number, length: number) => object;

/** Each by its name: a name that only the running program knows keeps the code of every built-in. */
const VIEWS = {
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float16Array,
  Float32Array,
  Float64Array,
  BigInt64Array,
  BigUint64Array,
  DataView,
} as unknown as Record<string, ViewClass>;

/** The name of the class of a view, as {@link viewOn} takes it. */
export const viewKind = (view: ArrayBufferView): string =>
  view instanceof DataView ? "DataView" : (view as Uint8Array)[Symbol.toStringTag];

export function viewOn(kind: string, buffer: unknown, byteOffset: number, length: number): object {
  return new VIEWS[kind]!(buffer, byteOffset, length);
}

/** The items of a `transfer` list, each an ArrayBuffer that the caller gives away. */
export function transferable(transfer: Iterable<unknown> | undefined): NewerBuffer[] {
  const list = transfer === undefined ? [] : [...transfer];
  list.forEach((item, index) => {
    if (!(item instanceof ArrayBuffer) || (item as NewerBuffer).detached || list.indexOf(item) !== index)
      throw new DOMException("Value not transferable", "DataCloneError");
  });
  return list as NewerBuffer[];
}
