// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node's `Buffer` for a server that uses only common functions of it (`src/node/library/lean-buffer.ts`).
const { library } = requireBuiltin;
const { decode, encode, encodingOf, fitting, utf8LengthOf } = library.internalBinding("buffer/text");
const { compareBytes, indexOfBytes } = library.internalBinding("buffer/search");
const { checkBytes, checkNumber, checkOffset, coded, outOfBounds, outOfRange, wrongType } =
  requireBuiltin("lean/errors");
const { isAscii } = requireBuiltin("lean/http/bytes");

/** The one name of `encoding`, which may be left out. */
function knownEncoding(encoding) {
  if (encoding === undefined || encoding === "utf8") return "utf8";
  const known = encodingOf(encoding);
  if (known === undefined) throw coded(TypeError, "ERR_UNKNOWN_ENCODING", `Unknown encoding: ${encoding}`);
  return known;
}

/** A `Buffer` over the bytes that `encode` has made. */
const over = (bytes) => new Buffer(bytes.buffer, 0, bytes.length);

function fromText(text, encoding) {
  return over(encode(text, typeof encoding === "string" && encoding !== "" ? knownEncoding(encoding) : "utf8"));
}

function fromArrayBuffer(source, offset, length) {
  const start = offset === undefined ? 0 : +offset || 0;
  const room = source.byteLength - start;
  if (room < 0) throw outOfBounds("offset");
  if (length === undefined) return new Buffer(source, start);
  const size = +length > 0 ? +length : 0;
  if (size > room) throw outOfBounds("length");
  return new Buffer(source, start, size);
}

const isArrayBuffer = (value) => value instanceof ArrayBuffer || value instanceof SharedArrayBuffer;
const fromList = (list) => (list.length > 0 ? new Buffer(list) : new Buffer(0));

function fromObject(source, encoding, length) {
  if (isArrayBuffer(source)) return fromArrayBuffer(source, encoding, length);
  const value = source.valueOf && source.valueOf();
  if (value !== source && (typeof value === "string" || (typeof value === "object" && value !== null)))
    return Buffer.from(value, encoding, length);
  if (source.length !== undefined || isArrayBuffer(source.buffer))
    return typeof source.length === "number" ? fromList(source) : new Buffer(0);
  if (source.type === "Buffer" && Array.isArray(source.data)) return fromList(source.data);
  const toPrimitive = source[Symbol.toPrimitive];
  const text = typeof toPrimitive === "function" ? toPrimitive.call(source, "string") : undefined;
  return typeof text === "string" ? fromText(text, encoding) : undefined;
}

/** Where a part that starts or ends at `offset` does so in `length` bytes. */
function placeOf(offset, length) {
  const place = Math.trunc(offset) || 0;
  return place < 0 ? Math.max(place + length, 0) : Math.min(place, length);
}

/** The place of `value` in `buffer`; the arguments are those of `indexOf` and `lastIndexOf`. */
function placeIn(buffer, value, offset, end, encoding, isForward) {
  if (typeof offset === "string") return placeIn(buffer, value, undefined, undefined, offset, isForward);
  if (typeof end === "string") return placeIn(buffer, value, offset, undefined, end, isForward);
  const start = Number.isNaN(+offset) ? (isForward ? 0 : buffer.length) : +offset;
  if (typeof value === "number") return indexOfBytes(buffer, [value & 255], start, isForward, end, 1, false);
  const isText = typeof value === "string";
  if (!isText && !(value instanceof Uint8Array))
    throw wrongType("value", "one of type number or string or an instance of Buffer or Uint8Array", value);
  const known = isText ? knownEncoding(encoding) : (encoding !== undefined && encodingOf(encoding)) || "utf8";
  const unit = known === "utf16le" ? 2 : 1;
  return indexOfBytes(buffer, isText ? encode(value, known) : value, start, isForward, end, unit, isText);
}

const textEncoding = (encoding) => (encoding ? knownEncoding(encoding) : "utf8");

/** Writes what fits of `text` into `room` bytes from `start` on. */
function put(buffer, text, start, room, encoding) {
  if (typeof text !== "string") throw coded(TypeError, "ERR_INVALID_ARG_TYPE", "argument must be a string");
  const known = textEncoding(encoding);
  const bytes = encode(text, known);
  const size = fitting(bytes, Math.min(room, buffer.length - start), known);
  buffer.set(size === bytes.length ? bytes : bytes.subarray(0, size), start);
  return size;
}

/** What `fill` repeats: bytes that it does not change, or a number for one. */
function patternOf(value, encoding) {
  if (typeof value === "string") {
    if (encoding && typeof encoding !== "string") throw wrongType("encoding", "of type string", encoding);
    const known = knownEncoding(encoding || undefined);
    return value === "" ? 0 : encode(value, known);
  }
  return ArrayBuffer.isView(value) ? bytesUnder(value).slice() : +value;
}

const bytesUnder = (view) => new Uint8Array(view.buffer, view.byteOffset, view.byteLength);

/** Node's `toInteger` for `copy`. */
const wholeOf = (value) => (Math.abs(value) <= Number.MAX_SAFE_INTEGER ? Math.floor(value) : 0);

const inspected = Symbol.for("nodejs.util.inspect.custom");
/** How many bytes `console.log` shows. */
const SHOWN = 50;

class Buffer extends Uint8Array {
  static from(value, encoding, length) {
    if (typeof value === "string") return fromText(value, encoding);
    const buffer = typeof value === "object" && value !== null ? fromObject(value, encoding, length) : undefined;
    if (buffer !== undefined) return buffer;
    const kinds = "of type string or an instance of Buffer, ArrayBuffer, or Array or an Array-like Object";
    throw wrongType("first argument", kinds, value);
  }
  static of(...items) {
    return new Buffer(items);
  }
  static alloc(size, fill, encoding) {
    checkNumber("size", size);
    const buffer = new Buffer(size);
    return fill === undefined || fill === 0 || size === 0 ? buffer : buffer.fill(fill, 0, buffer.length, encoding);
  }
  static allocUnsafe(size) {
    checkNumber("size", size);
    return new Buffer(size);
  }
  static allocUnsafeSlow(size) {
    return Buffer.allocUnsafe(size);
  }
  static isBuffer(value) {
    return value instanceof Buffer;
  }
  static isEncoding(encoding) {
    return typeof encoding === "string" && encodingOf(encoding) !== undefined;
  }
  static byteLength(value, encoding) {
    if (typeof value !== "string") {
      if (ArrayBuffer.isView(value) || isArrayBuffer(value)) return value.byteLength;
      throw wrongType("string", "of type string or an instance of Buffer or ArrayBuffer", value);
    }
    const known = (encoding && encodingOf(encoding)) || "utf8";
    const { length } = value;
    if (known === "utf8") return isAscii(value) ? length : utf8LengthOf(value);
    if (known === "utf16le") return length * 2;
    if (known === "hex") return length >>> 1;
    if (known === "latin1" || known === "ascii") return length;
    const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
    return ((length - padding) * 3) >>> 2;
  }
  static compare(left, right) {
    checkBytes("buf1", left);
    checkBytes("buf2", right);
    return compareBytes(left, right);
  }
  static concat(list, length) {
    if (!Array.isArray(list)) throw wrongType("list", "an instance of Array", list);
    if (list.length === 0) return new Buffer(0);
    if (length !== undefined) checkOffset("length", length);
    let size = 0;
    for (let index = 0; index < list.length; index++) {
      checkBytes(`list[${index}]`, list[index]);
      size += list[index].length;
    }
    const whole = new Buffer(length ?? size);
    let at = 0;
    for (let index = 0; index < list.length && at < whole.length; index++) {
      const part = list[index];
      const room = whole.length - at;
      whole.set(part.length > room ? part.subarray(0, room) : part, at);
      at += part.length;
    }
    return whole;
  }

  toString(encoding, start, end) {
    const from = start > 0 ? Math.trunc(start) : 0;
    const to = end === undefined || end > this.length ? this.length : Math.trunc(end) || 0;
    if (from >= to) return "";
    const isWhole = from === 0 && to === this.length;
    return decode(isWhole ? this : this.subarray(from, to), knownEncoding(encoding));
  }
  toLocaleString(encoding, start, end) {
    return this.toString(encoding, start, end);
  }
  toJSON() {
    return { type: "Buffer", data: Array.from(this) };
  }
  [inspected]() {
    return this.inspect();
  }
  inspect() {
    const more = this.length - SHOWN;
    const bytes = Array.from(this.subarray(0, SHOWN), (byte) => " " + byte.toString(16).padStart(2, "0"));
    return `<Buffer${bytes.length > 0 ? bytes.join("") : " "}${more > 0 ? ` ... ${more} more byte${more > 1 ? "s" : ""}` : ""}>`;
  }

  get parent() {
    return this.buffer;
  }
  get offset() {
    return this.byteOffset;
  }
  subarray(start, end) {
    const from = placeOf(start, this.length);
    const to = end === undefined ? this.length : placeOf(end, this.length);
    return new Buffer(this.buffer, this.byteOffset + from, Math.max(to - from, 0));
  }
  slice(start, end) {
    return this.subarray(start, end);
  }
  equals(other) {
    checkBytes("otherBuffer", other);
    return this.length === other.length && compareBytes(this, other) === 0;
  }
  compare(target, targetStart = 0, targetEnd = target?.length, start = 0, end = this.length) {
    checkBytes("target", target);
    checkOffset("targetStart", targetStart);
    checkOffset("targetEnd", targetEnd, target.length);
    checkOffset("sourceStart", start);
    checkOffset("sourceEnd", end, this.length);
    return compareBytes(this.subarray(start, end), target.subarray(targetStart, targetEnd));
  }
  copy(target, targetStart, sourceStart, sourceEnd) {
    if (!ArrayBuffer.isView(target)) throw wrongType("target", "an instance of Buffer or Uint8Array", target);
    const at = wholeOf(targetStart);
    const from = wholeOf(sourceStart);
    const to = sourceEnd === undefined ? this.length : wholeOf(sourceEnd);
    if (at < 0) throw outOfRange("targetStart", ">= 0", at);
    if (from < 0 || from > this.length) throw outOfRange("sourceStart", `>= 0 && <= ${this.length}`, from);
    if (to < 0) throw outOfRange("sourceEnd", ">= 0", to);
    const count = Math.min(to - from, target.byteLength - at, this.length - from);
    if (count <= 0) return 0;
    bytesUnder(target).set(this.subarray(from, from + count), at);
    return count;
  }
  indexOf(value, offset, end, encoding) {
    return placeIn(this, value, offset, end, encoding, true);
  }
  lastIndexOf(value, offset, end, encoding) {
    return placeIn(this, value, offset, end, encoding, false);
  }
  includes(value, offset, end, encoding) {
    return placeIn(this, value, offset, end, encoding, true) !== -1;
  }
  write(text, offset, length, encoding) {
    // Without a start Node looks at nothing behind it.
    if (offset === undefined) return put(this, text, 0, this.length, undefined);
    if (length === undefined && typeof offset === "string") return put(this, text, 0, this.length, offset);
    checkOffset("offset", offset, this.length);
    if (typeof length === "string") return put(this, text, offset, this.length, length);
    if (length !== undefined) checkOffset("length", length, this.length);
    return put(this, text, offset, length ?? this.length, encoding);
  }
  fill(value, offset, end, encoding) {
    const isText = typeof value === "string";
    if (isText && typeof offset === "string") return this.fill(value, 0, this.length, offset);
    if (isText && typeof end === "string") return this.fill(value, offset, this.length, end);
    if (offset === undefined) return this.fill(value, 0, this.length, undefined);
    const pattern = patternOf(value, encoding);
    checkOffset("offset", offset);
    if (end !== undefined) checkOffset("end", end, this.length);
    const stop = end ?? this.length;
    if (offset >= stop) return this;
    if (typeof pattern === "number") return super.fill(pattern, offset, stop);
    if (pattern.length === 0)
      throw coded(TypeError, "ERR_INVALID_ARG_VALUE", `The argument 'value' is invalid. Received '${value}'`);
    for (let index = offset; index < stop; index++) this[index] = pattern[(index - offset) % pattern.length];
    return this;
  }
}

module.exports = { Buffer };
