// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** One-dimensional unsigned byte buffers known during staged evaluation. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import type { Call } from "./builtins.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { indexOf, placesOf, position } from "./indices.js";
import { repeated } from "./scalars.js";
import { type Signature, takes } from "./signatures.js";
import { bool, bytes, byteUnit, Cells, int, NONE, str, tuple, typeName, type Value } from "./values.js";

type Bytes = ReturnType<typeof bytes>;
export type ByteBuffer = Bytes | ByteArray | MemoryView;

export const isBuffer = (value: Value): value is ByteBuffer =>
  value.kind === "bytes" || value.kind === "bytearray" || value.kind === "memoryview";

export class ByteArray {
  readonly kind = "bytearray";
  readonly cells: Cells;
  readonly exports = new Cells();

  replace(run: Evaluator, data: string, at: Node): Value {
    // Implicit destruction of a temporary view is not observable in this evaluator.
    if (this.exports.size && this.value.length !== data.length)
      return refuse("resizing a bytearray with possibly active memoryviews is not supported", at);
    run.heap.set(this.cells, "data", bytes(data));
    return NONE;
  }

  constructor(data: Bytes) {
    this.cells = new Cells([["data", data]]);
  }

  get value(): string {
    return (this.cells.get("data") as Bytes).value;
  }
}

/** A child keeps the exporter, not its parent. Releasing either view leaves the other valid. */
export class MemoryView {
  readonly kind = "memoryview";
  readonly state = new Cells();

  constructor(
    readonly source: Bytes | ByteArray,
    readonly start = 0,
    readonly length = source.value.length,
    readonly stride = 1,
    readonly readOnly = source.kind === "bytes",
    readonly owner: Value = source,
  ) {}

  get contiguous(): boolean {
    return this.stride === 1 || this.length < 2;
  }

  check(at: Node): this {
    if (this.state.has("released")) raise("ValueError", "operation forbidden on released memoryview object", at);
    return this;
  }

  place(index: number): number {
    return this.start + index * this.stride;
  }

  read(at: Node): string {
    const data = this.check(at).source.value;
    if (this.contiguous) return data.slice(this.start, this.start + this.length);
    let result = "";
    for (let i = 0; i < this.length; i++) result += data[this.place(i)];
    return result;
  }

  copy(readOnly = this.readOnly): MemoryView {
    return new MemoryView(this.source, this.start, this.length, this.stride, readOnly, this.owner);
  }

  expose(run: Evaluator): this {
    if (this.source.kind === "bytearray") run.heap.set(this.source.exports, String(this.state.born), NONE);
    return this;
  }

  release(run: Evaluator): Value {
    if (this.source.kind === "bytearray" && !this.state.has("released"))
      run.heap.delete(this.source.exports, String(this.state.born));
    run.heap.set(this.state, "released", NONE);
    return NONE;
  }
}

export function asView(value: Value, at: Node): MemoryView {
  if (value.kind === "memoryview") return value.check(at);
  if (isBuffer(value)) return new MemoryView(value);
  return raise("TypeError", `memoryview: a bytes-like object is required, not '${typeName(value)}'`, at);
}

export const snapshot = (value: ByteBuffer, at: Node): Bytes =>
  value.kind === "bytes" ? value : bytes(value.kind === "memoryview" ? value.read(at) : value.value);

export function unit(run: Evaluator, item: Value, noun: "byte" | "bytes", at: Node): string {
  const given = indexOf(run, item, at);
  if (given.kind === "dynamic") return refuse("a byte known only at run time is not supported", at);
  if (given.kind !== "int" && given.kind !== "bool")
    return raise("TypeError", `'${typeName(given)}' object cannot be interpreted as an integer`, at);
  return byteUnit(given.value, noun, at);
}

function construct(run: Evaluator, source: Value | undefined, mutable: boolean, at: Node): Bytes {
  if (!source) return bytes("");
  if (isBuffer(source)) return snapshot(source, at);
  if (source.kind === "str") return raise("TypeError", "string argument without an encoding", at);
  if (source.kind === "int" || source.kind === "bool") {
    if (Number(source.value) < 0) return raise("ValueError", "negative count", at);
    return bytes(repeated("\0", source.value, at));
  }
  return bytes(iteratedBytes(run, source, mutable, at));
}

function iteratedBytes(run: Evaluator, source: Value, mutable: boolean, at: Node): string {
  return run
    .iterate(source, at)
    .map((item) => unit(run, item, mutable ? "byte" : "bytes", at))
    .join("");
}

export function arrayInput(run: Evaluator, value: Value, extend: boolean, at: Node): string {
  if (isBuffer(value)) {
    if (extend && value.kind === "memoryview" && !value.check(at).contiguous)
      return raise("TypeError", "can't set bytearray slice from memoryview", at);
    return snapshot(value, at).value;
  }
  if (
    value.kind === "str" ||
    value.kind === "int" ||
    value.kind === "bool" ||
    value.kind === "float" ||
    value.kind === "none"
  ) {
    if (!extend) return raise("TypeError", "can assign only bytes, buffers, or iterables of ints in range(0, 256)", at);
    return raise(
      "TypeError",
      value.kind === "str"
        ? "expected iterable of integers; got: 'str'"
        : `can't extend bytearray with ${typeName(value)}`,
      at,
    );
  }
  return iteratedBytes(run, value, true, at);
}

export function bufferConstructor(mutable: boolean): Signature<Call> {
  return takes<Call>(
    [0, 3],
    (run, [source, ...args], at, keywords) => {
      let data: Value;
      if (args.length || keywords.size) {
        if (source?.kind !== "str" || (!args.length && !keywords.has("encoding")))
          return refuse("bytes with an encoding needs a string here", at);
        data = run.callMethod(source, "encode", args, at, keywords);
        if (data.kind !== "bytes") return refuse("a text encoder must return bytes", at);
      } else data = construct(run, source, mutable, at);
      return mutable ? new ByteArray(data) : data;
    },
    "encoding",
    "errors",
  );
}

function offset(view: MemoryView, index: Value, at: Node): number {
  if (index.kind === "dynamic") return refuse("a byte index known only at run time is not supported", at);
  if (index.kind !== "int" && index.kind !== "bool") return raise("TypeError", "memoryview: invalid slice key", at);
  const number = Number(index.value);
  const place = number < 0 ? number + view.length : number;
  if (place < 0 || place >= view.length) return raise("IndexError", "index out of bounds on dimension 1", at);
  return view.place(place);
}

function section(view: MemoryView, slice: Extract<Value, { kind: "slice" }>, at: Node): MemoryView {
  const [start, stop, step] = placesOf(slice, view.length, at);
  const length = Math.max(0, Math.ceil((stop - start) / step));
  return new MemoryView(view.source, view.place(start), length, view.stride * step, view.readOnly, view.owner);
}

export function bufferItem(run: Evaluator, object: ByteBuffer, index: Value, at: Node): Value {
  if (index.kind === "slice") {
    const view = section(asView(object, at), index, at);
    if (object.kind === "memoryview") return view.expose(run);
    const data = bytes(view.read(at));
    return object.kind === "bytes" ? data : new ByteArray(data);
  }
  if (object.kind === "memoryview") return int(object.source.value.charCodeAt(offset(object.check(at), index, at)));
  if (index.kind === "dynamic") return refuse("a byte index known only at run time is not supported", at);
  return int(
    object.value.charCodeAt(position(index, object.value.length, object.kind === "bytes" ? "byte" : "bytearray", at)),
  );
}

export function writeBuffer(
  run: Evaluator,
  object: ByteArray | MemoryView,
  index: Value,
  value: Value,
  at: Node,
): void {
  const view = asView(object, at);
  if (view.readOnly || view.source.kind !== "bytearray") raise("TypeError", "cannot modify read-only memory", at);
  let result: string;
  if (index.kind === "slice") {
    const part = section(view, index, at);
    const data =
      object.kind === "bytearray"
        ? arrayInput(run, value, false, at)
        : isBuffer(value)
          ? snapshot(value, at).value
          : raise("TypeError", `a bytes-like object is required, not '${typeName(value)}'`, at);
    if (part.length !== data.length) {
      if (object.kind === "bytearray") {
        if (part.stride !== 1 && !data.length) {
          const removed = new Set<number>();
          for (let i = 0; i < part.length; i++) removed.add(part.place(i));
          object.replace(run, [...object.value].filter((_, i) => !removed.has(i)).join(""), at);
          return;
        }
        if (part.stride !== 1)
          raise(
            "ValueError",
            `attempt to assign bytes of size ${data.length} to extended slice of size ${part.length}`,
            at,
          );
        object.replace(
          run,
          object.value.slice(0, part.start) + data + object.value.slice(part.start + part.length),
          at,
        );
        return;
      }
      raise("ValueError", "memoryview assignment: lvalue and rvalue have different structures", at);
    }
    const items = [...view.source.value];
    for (let i = 0; i < part.length; i++) items[part.place(i)] = data[i]!;
    result = items.join("");
  } else {
    if (index.kind === "dynamic") refuse("assignment to a byte at a runtime index is not supported", at);
    const place = object.kind === "bytearray" ? position(index, view.length, "bytearray", at) : offset(view, index, at);
    if (object.kind === "memoryview") {
      if (value.kind === "dynamic") refuse("a byte known only at run time is not supported", at);
      if (value.kind !== "int" && value.kind !== "bool")
        raise("TypeError", "memoryview: invalid type for format 'B'", at);
      if (Number(value.value) < 0 || Number(value.value) > 255)
        raise("ValueError", "memoryview: invalid value for format 'B'", at);
    }
    const data = view.source.value;
    result = data.slice(0, place) + unit(run, value, "byte", at) + data.slice(place + 1);
  }
  view.source.replace(run, result, at);
}

export function viewAttribute(view: MemoryView, name: string, at: Node): Value | undefined {
  switch (name) {
    case "obj":
      return view.check(at).owner;
    case "format":
      view.check(at);
      return str("B");
    case "ndim":
    case "itemsize":
      view.check(at);
      return int(1);
    case "shape":
      return tuple([int(view.check(at).length)]);
    case "strides":
      return tuple([int(view.check(at).stride)]);
    case "suboffsets":
      view.check(at);
      return tuple([]);
    case "readonly":
      return bool(view.check(at).readOnly);
    case "nbytes":
      return int(view.check(at).length);
    case "c_contiguous":
    case "f_contiguous":
    case "contiguous":
      return bool(view.check(at).contiguous);
    default:
      return undefined;
  }
}

export const VIEW_CONSTRUCTOR = takes<Call>(
  [0, Infinity],
  (run, args, at, keywords) => {
    const count = args.length + keywords.size;
    if (count > 1) return raise("TypeError", `memoryview() takes at most 1 argument (${count} given)`, at);
    const value = args[0] ?? keywords.get("object");
    if (!value) return raise("TypeError", "memoryview() missing required argument 'object' (pos 1)", at);
    const view = asView(value, at);
    return (value.kind === "memoryview" ? view.copy() : view).expose(run);
  },
  "**",
);
