// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A view holds its exporter independently of its parent. Only the first axis can be sliced. */
import type { Node } from "../syntax.js";
import type { ByteArray } from "./buffers.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { placesOf } from "./indices.js";
import { castLayout, coordinate } from "./memory-shape.js";
import { packField, unpackField } from "./standard/binary-field.js";
import { sizes } from "./standard/struct-layout.js";
import { bytes, Cells, int, ListObject, NONE, type Value } from "./values.js";

export class MemoryView {
  readonly kind = "memoryview";
  readonly state = new Cells();
  readonly code: string;
  readonly itemsize: number;
  readonly shape: readonly number[];
  readonly strides: readonly number[];
  readonly row: number;
  readonly stride: number;
  readonly length: number;

  constructor(
    readonly source: ReturnType<typeof bytes> | ByteArray,
    readonly start = 0,
    length = source.kind === "bytearray" ? source.length : source.value.length,
    stride?: number,
    readonly readOnly = source.kind === "bytes",
    readonly owner: Value = source,
    readonly format = "B",
    shape: readonly number[] = [length],
  ) {
    this.code = format.at(-1)!;
    this.itemsize = sizes[this.code]!;
    this.shape = shape;
    this.length = shape[0] ?? 1;
    let row = 1;
    const steps = Array<number>(shape.length);
    for (let i = shape.length - 1; i > 0; i--) {
      steps[i] = row * this.itemsize;
      row *= shape[i]!;
    }
    this.row = row;
    this.stride = stride ?? row * this.itemsize;
    if (shape.length) steps[0] = this.stride;
    this.strides = steps;
  }

  get count(): number {
    return this.row * this.length;
  }
  get nbytes(): number {
    return this.count * this.itemsize;
  }
  get contiguous(): boolean {
    return this.length < 2 || this.stride === this.row * this.itemsize;
  }
  get fortran(): boolean {
    return !this.length || (this.contiguous && this.shape.filter((n) => n > 1).length <= 1);
  }

  check(at: Node): this {
    if (this.state.has("released")) raise("ValueError", "operation forbidden on released memoryview object", at);
    return this;
  }

  size(at: Node): number {
    if (!this.check(at).shape.length) return raise("TypeError", "0-dim memory has no length", at);
    return this.length;
  }

  iterable(at: Node): this {
    if (!this.check(at).shape.length) return raise("TypeError", "invalid indexing of 0-dim memory", at);
    if (this.shape.length > 1)
      return raise("NotImplementedError", "multi-dimensional sub-views are not implemented", at);
    return this;
  }

  place(flat: number): number {
    if (this.row === 1) return this.start + flat * this.stride;
    return this.start + Math.floor(flat / this.row) * this.stride + (flat % this.row) * this.itemsize;
  }

  item(index: number, at: Node): Value {
    const pos = this.place(index),
      data = this.source.value;
    if (this.code === "B") return int(data.charCodeAt(pos));
    return unpackField(data.slice(pos, pos + this.itemsize), this.code, true, at);
  }

  get(run: Evaluator, key: Value, at: Node): Value {
    if (!this.check(at).shape.length && key.kind === "ellipsis") return this;
    return this.item(coordinate(run, this.shape, key, at), at);
  }

  set(run: Evaluator, key: Value, value: Value, at: Node): void {
    if (this.check(at).readOnly || this.source.kind !== "bytearray")
      raise("TypeError", "cannot modify read-only memory", at);
    const pos = this.place(coordinate(run, this.shape, key, at, true));
    const code = this.code;
    const packed = packField(run, { code, width: this.itemsize, count: 1, offset: 0 }, value, true, at, (_, range) => {
      return range
        ? raise("ValueError", `memoryview: invalid value for format '${code}'`, at)
        : raise("TypeError", `memoryview: invalid type for format '${code}'`, at);
    });
    this.check(at);
    if (this.itemsize === 1) this.source.write(run, pos, packed);
    else {
      const data = this.source.value;
      this.source.replace(run, data.slice(0, pos) + packed + data.slice(pos + this.itemsize), at);
    }
  }

  list(at: Node): Value {
    this.check(at);
    let cursor = 0;
    const level = (d: number): Value =>
      d === this.shape.length
        ? this.item(cursor++, at)
        : new ListObject(Array.from({ length: this.shape[d]! }, () => level(d + 1)));
    return level(0);
  }

  read(at: Node, fortran = false): string {
    const data = this.check(at).source.value;
    if (this.contiguous && (!fortran || this.fortran)) return data.slice(this.start, this.start + this.nbytes);
    let result = "";
    if (!fortran || this.shape.length < 2) {
      for (let i = 0; i < this.length; i++) {
        const pos = this.start + i * this.stride;
        result += data.slice(pos, pos + this.row * this.itemsize);
      }
    } else {
      const visit = (axis: number, pos: number): void => {
        if (axis < 0) {
          result += data.slice(pos, pos + this.itemsize);
          return;
        }
        for (let i = 0; i < this.shape[axis]!; i++) visit(axis - 1, pos + i * this.strides[axis]!);
      };
      visit(this.shape.length - 1, this.start);
    }
    return result;
  }

  section(slice: Extract<Value, { kind: "slice" }>, at: Node): MemoryView {
    if (!this.shape.length) return raise("TypeError", "invalid indexing of 0-dim memory", at);
    const [start, stop, step] = placesOf(slice, this.length, at);
    const length = Math.max(0, Math.ceil((stop - start) / step));
    return new MemoryView(
      this.source,
      this.start + start * this.stride,
      length,
      this.stride * step,
      this.readOnly,
      this.owner,
      this.format,
      [length, ...this.shape.slice(1)],
    );
  }

  cast(format: Value, shape: Value | undefined, at: Node): MemoryView {
    if (!this.check(at).contiguous)
      return raise("TypeError", "memoryview: casts are restricted to C-contiguous views", at);
    const layout = castLayout(this.format, this.shape.length, this.nbytes, format, shape, at);
    return new MemoryView(
      this.source,
      this.start,
      layout.shape[0] ?? 1,
      undefined,
      this.readOnly,
      this.owner,
      layout.format,
      layout.shape,
    );
  }

  copy(readOnly = this.readOnly): MemoryView {
    return new MemoryView(
      this.source,
      this.start,
      this.length,
      this.stride,
      readOnly,
      this.owner,
      this.format,
      this.shape,
    );
  }

  expose(run: Evaluator): this {
    if (this.source.kind === "bytearray") {
      run.operands ??= [];
      run.heap.set(this.source.exports, String(this.state.born), int(run.heap.mark().writes));
    }
    return this;
  }

  release(run: Evaluator): Value {
    if (this.source.kind === "bytearray" && !this.state.has("released"))
      run.heap.delete(this.source.exports, String(this.state.born), false);
    run.heap.set(this.state, "released", NONE);
    return NONE;
  }
}
