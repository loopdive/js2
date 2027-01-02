// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Byte buffers and shaped views known during staged evaluation. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import type { Call } from "./builtins.js";
import { checkResize } from "./buffer-lifetime.js";
import { raise, Raised } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { indexOf, position, ssize } from "./indices.js";
import { collectionIterator, valuesOf } from "./iteration.js";
import { type Signature, takes } from "./signatures.js";
import { bool, bytes, byteUnit, Cells, int, NONE, str, tuple, typeName, type Value } from "./values.js";

import { castLayout } from "./memory-shape.js";
import { MemoryView } from "./memory-view.js";
export { MemoryView } from "./memory-view.js";
import { BytePages, changedByte } from "./byte-pages.js";

type Bytes = ReturnType<typeof bytes>;
export type ByteBuffer = Bytes | ByteArray | MemoryView;

export const isBuffer = (value: Value): value is ByteBuffer =>
  value.kind === "bytes" || value.kind === "bytearray" || value.kind === "memoryview";

export class ByteArray {
  readonly kind = "bytearray";
  readonly cells: Cells;
  readonly exports = new Cells();
  /** Transient C-level buffer exports held across synchronous callbacks. */
  pins = 0;

  replace(run: Evaluator, data: string, at: Node): Value {
    if (this.length !== data.length) checkResize(run, this, at);
    run.heap.set(this.cells, "data", bytes(data));
    return NONE;
  }

  constructor(data: Bytes) {
    this.cells = new Cells([["data", data]]);
  }

  private get data(): Bytes {
    return this.cells.get("data") as Bytes;
  }

  get length(): number {
    const data = this.data;
    return data instanceof BytePages ? data.length : data.value.length;
  }

  write(run: Evaluator, index: number, byte: string): void {
    run.heap.set(this.cells, "data", changedByte(this.data, index, byte));
  }

  get value(): string {
    return this.data.value;
  }
}

/** Only instances of the array module's class export shared packed storage. */
export function arrayView(run: Evaluator, value: Value, at: Node): MemoryView | undefined {
  if (value.kind !== "instance") return;
  const module = run.modules.get("array");
  const cls = module?.kind === "module" ? module.cells.get("array") : undefined;
  if (cls?.kind !== "class" || !value.type.order.includes(cls)) return;
  const data = value.cells.get("_data"),
    fmt = value.cells.get("_typecode");
  if (data?.kind !== "bytearray" || fmt?.kind !== "str") return refuse("invalid array storage", at);
  const layout = castLayout("B", 1, data.length, fmt, undefined, at);
  return new MemoryView(data, 0, layout.shape[0]!, undefined, false, value, layout.format);
}
export function asView(value: Value, at: Node, run?: Evaluator): MemoryView {
  if (value.kind === "memoryview") return value.check(at);
  if (isBuffer(value)) return new MemoryView(value);
  const packed = run && arrayView(run, value, at);
  if (packed) return packed;
  if (value.kind === "instance" && value.scalarValue?.kind === "bytes")
    return new MemoryView(value.scalarValue, 0, undefined, 1, true, value);
  return raise("TypeError", `memoryview: a bytes-like object is required, not '${typeName(value)}'`, at);
}

export const snapshot = (value: ByteBuffer, at: Node): Bytes =>
  value.kind === "bytes" ? value : bytes(value.kind === "memoryview" ? value.read(at) : value.value);

export function unit(run: Evaluator, item: Value, noun: "byte" | "bytes", at: Node): string {
  const given = indexOf(run, item, at);
  if (given.kind === "dynamic") return refuse("a byte known only at run time is not supported", at);
  if (given.kind === "wide") return raise("ValueError", noun + " must be in range(0, 256)", at);
  if (given.kind !== "int" && given.kind !== "bool")
    return raise("TypeError", `'${typeName(given)}' object cannot be interpreted as an integer`, at);
  return byteUnit(given.value, noun, at);
}

/** Bytes conversion, with the size constructor disabled for int.from_bytes. */
export function immutableBytes(run: Evaluator, source: Value, at: Node, allowSize = false): Bytes {
  const data = run.special(source, "__bytes__", [], at);
  if (data)
    return data.kind === "bytes"
      ? data
      : raise("TypeError", `__bytes__ returned non-bytes (type ${typeName(data)})`, at);
  if (!allowSize && ["str", "int", "bool", "wide", "float", "none"].includes(source.kind))
    return raise("TypeError", `cannot convert '${typeName(source)}' object to bytes`, at);
  return construct(run, source, false, at, allowSize);
}

function zeroBytes(n: number, at: Node): Bytes {
  if (n < 0) return raise("ValueError", "negative count", at);
  try {
    return bytes("\0".repeat(n));
  } catch (e) {
    if (e instanceof RangeError) return raise("MemoryError", "", at);
    throw e;
  }
}

function construct(run: Evaluator, source: Value | undefined, mutable: boolean, at: Node, allowSize = true): Bytes {
  if (!source) return bytes("");
  if (source.kind === "instance" && source.scalarValue?.kind === "bytes") return bytes(source.scalarValue.value);
  if (isBuffer(source)) return snapshot(source, at);
  const packed = arrayView(run, source, at);
  if (packed) return snapshot(packed, at);
  if (source.kind === "str") return raise("TypeError", "string argument without an encoding", at);
  if (
    allowSize &&
    (source.kind === "int" ||
      source.kind === "bool" ||
      source.kind === "wide" ||
      (source.kind === "instance" && source.type.find("__index__")))
  ) {
    let count: Value;
    try {
      count = indexOf(run, source, at);
    } catch (e) {
      if (!(e instanceof Raised && e.exception === "TypeError")) throw e;
      return bytes(iteratedBytes(run, source, mutable, at));
    }
    if (count.kind === "dynamic") return refuse("a buffer size known only at run time is not supported", at);
    if (count.kind !== "int" && count.kind !== "wide" && count.kind !== "bool")
      return raise("TypeError", "__index__ returned non-int (type " + typeName(count) + ")", at);
    return zeroBytes(
      ssize(Number(count.value), at, "cannot fit '" + typeName(source) + "' into an index-sized integer"),
      at,
    );
  }
  if (source.kind === "float" || source.kind === "none")
    return raise(
      "TypeError",
      "cannot convert '" + typeName(source) + "' object to " + (mutable ? "bytearray" : "bytes"),
      at,
    );
  return bytes(iteratedBytes(run, source, mutable, at));
}

function iteratedBytes(run: Evaluator, source: Value, mutable: boolean, at: Node): string {
  // Convert each element before advancing. __index__ can change the next element or exhaust the list.
  const items = source.kind === "tuple" ? source.items : valuesOf(collectionIterator(run, source, at), at);
  let data = "";
  for (const item of items) data += unit(run, item, mutable ? "byte" : "bytes", at);
  return data;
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
  const name = mutable ? "bytearray" : "bytes";
  return takes<Call>(
    [0, 3],
    (run, args, at, keywords) => {
      for (const [i, key] of ["source", "encoding", "errors"].entries()) {
        if (args[i] && keywords.has(key))
          return raise("TypeError", `argument for ${name}() given by name ('${key}') and position (${i + 1})`, at);
      }
      const source = args[0] ?? keywords.get("source");
      const encoding = args[1] ?? keywords.get("encoding"),
        errors = args[2] ?? keywords.get("errors");
      let data: Value;
      if (encoding || errors) {
        const bad =
          encoding && encoding.kind !== "str" ? "encoding" : errors && errors.kind !== "str" ? "errors" : undefined;
        if (bad) {
          const value = bad === "encoding" ? encoding! : errors!;
          if (value.kind === "dynamic") return refuse("a codec name known only at run time is not supported", at);
          return raise("TypeError", `${name}() argument '${bad}' must be str, not ${typeName(value)}`, at);
        }
        if (source?.kind !== "str")
          return raise("TypeError", (encoding ? "encoding" : "errors") + " without a string argument", at);
        if (!encoding) return raise("TypeError", "string argument without an encoding", at);
        data = run.callMethod(source, "encode", errors ? [encoding, errors] : [encoding], at);
        if (data.kind !== "bytes") return refuse("a text encoder must return bytes", at);
      } else data = source && !mutable ? immutableBytes(run, source, at, true) : construct(run, source, mutable, at);
      return mutable ? new ByteArray(data) : data;
    },
    "source",
    "encoding",
    "errors",
  );
}

export function bufferItem(run: Evaluator, object: ByteBuffer, index: Value, at: Node): Value {
  if (index.kind === "slice") {
    const view = asView(object, at).section(index, at);
    if (object.kind === "memoryview") return view.expose(run);
    const data = bytes(view.read(at));
    return object.kind === "bytes" ? data : new ByteArray(data);
  }
  if (object.kind === "memoryview") return object.get(run, index, at);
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
  if (index.kind === "slice") {
    if (!view.shape.length) raise("TypeError", "invalid indexing of 0-dim memory", at);
    if (view.shape.length > 1)
      raise("NotImplementedError", "memoryview slice assignments are currently restricted to ndim = 1", at);
    const part = view.section(index, at);
    const data =
      object.kind === "bytearray"
        ? arrayInput(run, value, false, at)
        : isBuffer(value)
          ? snapshot(value, at).value
          : raise("TypeError", `a bytes-like object is required, not '${typeName(value)}'`, at);
    if (
      object.kind === "memoryview" &&
      (value.kind === "memoryview" ? value.shape.length !== 1 || part.code !== value.code : part.code !== "B")
    )
      raise("ValueError", "memoryview assignment: lvalue and rvalue have different structures", at);
    if (part.nbytes !== data.length) {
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
    for (let i = 0; i < part.length; i++)
      for (let b = 0; b < part.itemsize; b++) items[part.place(i) + b] = data[i * part.itemsize + b]!;
    view.source.replace(run, items.join(""), at);
  } else {
    if (index.kind === "dynamic") refuse("assignment to a byte at a runtime index is not supported", at);
    if (object.kind === "memoryview") {
      object.set(run, index, value, at);
      return;
    }
    view.source.write(run, position(index, view.length, "bytearray", at), unit(run, value, "byte", at));
  }
}

export function viewAttribute(view: MemoryView, name: string, at: Node): Value | undefined {
  switch (name) {
    case "obj":
      return view.check(at).owner;
    case "format":
      return str(view.check(at).format);
    case "itemsize":
      return int(view.check(at).itemsize);
    case "ndim":
      return int(view.check(at).shape.length);
    case "shape":
      return tuple(view.check(at).shape.map(int));
    case "strides":
      return tuple(view.check(at).strides.map(int));
    case "suboffsets":
      view.check(at);
      return tuple([]);
    case "readonly":
      return bool(view.check(at).readOnly);
    case "nbytes":
      return int(view.check(at).nbytes);
    case "f_contiguous":
      return bool(view.check(at).fortran);
    case "c_contiguous":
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
    const view = asView(value, at, run);
    return (value.kind === "memoryview" ? view.copy() : view).expose(run);
  },
  "**",
);
