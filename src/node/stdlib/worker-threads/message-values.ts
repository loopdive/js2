// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10123) A value as the bytes of a message and back: StructuredSerialize and StructuredDeserialize (HTML Standard §2.7).
 * A SharedArrayBuffer goes by its name, so both sides have the same bytes. An object that is met again goes by its place
 * among those before it.
 */
import {
  attachedBytes,
  bufferLike,
  defineHidden,
  defineMember,
  ERROR_MEMBERS,
  errorOf,
  errorParts,
  cloneKindOf,
  type NewerBuffer,
  refuse,
  viewKind,
  viewOn,
} from "../../../stdlib/web/cloneable.js";
import { isObject } from "../../../stdlib/web/values.js";
import type { ByteReader, ByteWriter } from "./message-bytes.js";

declare const __js2wasm_shared_buffer_name: (buffer: SharedArrayBuffer) => number;
declare const __js2wasm_shared_buffer_named: (name: number) => SharedArrayBuffer;

/** The byte that a value begins with. Those of the simple values say all but a number, a BigInt or a text. */
const MARK = {
  end: 0,
  undefined: 1,
  null: 2,
  true: 3,
  false: 4,
  number: 5,
  bigint: 6,
  string: 7,
  again: 8,
  Array: 9,
  Map: 10,
  Set: 11,
  Date: 12,
  RegExp: 13,
  Error: 14,
  ArrayBuffer: 15,
  SharedArrayBuffer: 16,
  View: 17,
  Wrapper: 18,
  Object: 19,
};

/** The places of the objects that were written, by the object. */
type Places = Map<object, number>;

function writeSimple(to: ByteWriter, value: unknown): void {
  if (typeof value === "number") {
    to.byte(MARK.number);
    to.number(value);
  } else if (typeof value === "bigint") {
    to.byte(MARK.bigint);
    to.text(String(value));
  } else if (typeof value === "string") {
    to.byte(MARK.string);
    to.text(value);
  } else if (typeof value === "boolean") to.byte(value ? MARK.true : MARK.false);
  else if (typeof value === "symbol") refuse(value);
  else to.byte(value === null ? MARK.null : MARK.undefined);
}

export function writeValue(to: ByteWriter, value: unknown, places: Places): void {
  if (!isObject(value)) {
    writeSimple(to, value);
    return;
  }
  const place = places.get(value);
  if (place !== undefined) {
    to.byte(MARK.again);
    to.number(place);
    return;
  }
  const kind = cloneKindOf(value);
  places.set(value, places.size);
  to.byte(MARK[kind]);
  switch (kind) {
    case "Array":
      to.number((value as unknown[]).length);
      writeMembers(to, value, Object.keys(value), places);
      break;
    case "Object":
      writeMembers(to, value, Object.keys(value), places);
      break;
    case "Map":
      writeAll(to, [...(value as Map<unknown, unknown>)].flat(), places);
      break;
    case "Set":
      writeAll(to, [...(value as Set<unknown>)], places);
      break;
    case "Date":
      to.number((value as Date).getTime());
      break;
    case "RegExp":
      to.text((value as RegExp).source);
      to.text((value as RegExp).flags);
      break;
    case "Error":
      writeError(to, value as Error, places);
      break;
    case "ArrayBuffer":
      writeBuffer(to, value as NewerBuffer);
      break;
    case "SharedArrayBuffer":
      to.number(__js2wasm_shared_buffer_name(value as SharedArrayBuffer));
      break;
    case "View":
      writeView(to, value as Uint8Array, places);
      break;
    case "Wrapper":
      writeSimple(to, value.valueOf());
      break;
  }
}

function writeAll(to: ByteWriter, values: readonly unknown[], places: Places): void {
  to.number(values.length);
  for (const value of values) writeValue(to, value, places);
}

/** Those of `keys` that `from` still has: a getter that ran before may have deleted one. */
function writeMembers(to: ByteWriter, from: object, keys: readonly string[], places: Places): void {
  for (const key of keys) {
    if (!Object.hasOwn(from, key)) continue;
    to.byte(MARK.string);
    to.text(key);
    writeValue(to, (from as Record<string, unknown>)[key], places);
  }
  to.byte(MARK.end);
}

function writeError(to: ByteWriter, error: Error, places: Places): void {
  const { name, message } = errorParts(error);
  to.text(name);
  writeSimple(to, message);
  writeMembers(to, error, ERROR_MEMBERS, places);
}

function writeBuffer(to: ByteWriter, buffer: NewerBuffer): void {
  // -1: it cannot grow.
  to.number(buffer.resizable ? buffer.maxByteLength : -1);
  to.data(attachedBytes(buffer));
}

function writeView(to: ByteWriter, view: Uint8Array, places: Places): void {
  to.text(viewKind(view));
  to.number(view.byteOffset);
  to.number(view.length ?? view.byteLength);
  writeValue(to, view.buffer, places);
}

/** The value that comes next in `from`, whose objects so far are `objects`. */
export function readValue(from: ByteReader, objects: object[]): unknown {
  const mark = from.byte();
  switch (mark) {
    case MARK.undefined:
      return undefined;
    case MARK.null:
      return null;
    case MARK.true:
      return true;
    case MARK.false:
      return false;
    case MARK.number:
      return from.number();
    case MARK.bigint:
      return BigInt(from.text());
    case MARK.string:
      return from.text();
    case MARK.again:
      return objects[from.number()];
    default:
      return readObject(from, mark, objects);
  }
}

function readObject(from: ByteReader, mark: number, objects: object[]): object {
  // Its own place comes before those of the objects in it.
  const place = objects.length;
  const remember = <T extends object>(value: T): T => (objects[place] = value) as T;
  switch (mark) {
    case MARK.Array:
      return readMembers(from, remember(new Array(from.number())), defineMember, objects);
    case MARK.Object:
      return readMembers(from, remember({}), defineMember, objects);
    case MARK.Map:
      return readMap(from, remember(new Map()), objects);
    case MARK.Set:
      return readSet(from, remember(new Set()), objects);
    case MARK.Date:
      return remember(new Date(from.number()));
    case MARK.RegExp:
      return remember(new RegExp(from.text(), from.text()));
    case MARK.Error:
      return readMembers(
        from,
        remember(errorOf(from.text(), readValue(from, objects) as string | undefined)),
        defineHidden,
        objects,
      );
    case MARK.ArrayBuffer:
      return remember(readBuffer(from));
    case MARK.SharedArrayBuffer:
      return remember(__js2wasm_shared_buffer_named(from.number()));
    case MARK.View:
      remember({});
      return remember(readView(from, objects));
    default:
      return remember(Object(readValue(from, objects)) as object);
  }
}

function readMembers<T extends object>(
  from: ByteReader,
  to: T,
  define: (target: object, key: string, value: unknown) => void,
  objects: object[],
): T {
  while (from.byte() !== MARK.end) {
    const key = from.text();
    define(to, key, readValue(from, objects));
  }
  return to;
}

function readMap(from: ByteReader, map: Map<unknown, unknown>, objects: object[]): object {
  for (let count = from.number(); count > 0; count -= 2) {
    const key = readValue(from, objects);
    map.set(key, readValue(from, objects));
  }
  return map;
}

function readSet(from: ByteReader, set: Set<unknown>, objects: object[]): object {
  for (let count = from.number(); count > 0; count--) set.add(readValue(from, objects));
  return set;
}

function readBuffer(from: ByteReader): ArrayBuffer {
  const maxByteLength = from.number();
  return bufferLike({ resizable: maxByteLength >= 0, maxByteLength }, from.data());
}

function readView(from: ByteReader, objects: object[]): object {
  const kind = from.text();
  const byteOffset = from.number();
  const length = from.number();
  return viewOn(kind, readValue(from, objects), byteOffset, length);
}
