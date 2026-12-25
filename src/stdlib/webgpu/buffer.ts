// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9529) `GPUBuffer`. What the program maps is a copy: read when it is asked for, written back by `unmap`. */
import { checked, collectErrors } from "./errors.js";
import { perform, putBytes, putSize, putText, putWord, takeBytes, begin } from "./request.js";
import { type Labeled, operationError, size, whole } from "./values.js";

export const GPUMapMode = { READ: 1, WRITE: 2 };
export const GPUBufferUsage = {
  MAP_READ: 1,
  MAP_WRITE: 2,
  COPY_SRC: 4,
  COPY_DST: 8,
  INDEX: 16,
  VERTEX: 32,
  UNIFORM: 64,
  STORAGE: 128,
  INDIRECT: 256,
  QUERY_RESOLVE: 512,
};

export interface BufferDescriptor extends Labeled {
  readonly size: number;
  readonly usage: number;
  readonly mappedAtCreation?: boolean;
}
interface Range {
  readonly from: number;
  readonly bytes: ArrayBuffer;
}

export class GPUBuffer {
  readonly __js2b_id: number;
  readonly size: number;
  readonly usage: number;
  label: string;
  mapState = "unmapped";
  private mapped = { from: 0, end: 0, writes: false };
  private ranges: Range[] = [];

  constructor(
    private readonly device: number,
    descriptor: BufferDescriptor,
  ) {
    this.size = size(descriptor.size, "the size of a buffer");
    this.usage = whole(descriptor.usage, "the usage of a buffer");
    this.label = String(descriptor.label ?? "");
    const isMapped = descriptor.mappedAtCreation === true;
    if (isMapped && this.size % 4 !== 0)
      throw new RangeError("the size of a buffer that is mapped at creation must be a multiple of 4");
    begin(device);
    putText(this.label);
    putSize(this.size);
    putWord(this.usage);
    putWord(isMapped ? 1 : 0);
    this.__js2b_id = checked("createBuffer");
    if (isMapped) this.map(0, this.size, true);
  }

  private map(from: number, end: number, writes: boolean): void {
    this.mapState = "mapped";
    this.mapped = { from, end, writes };
  }

  /** The program waits here for the graphics processor, and not in a later turn. */
  async mapAsync(mode: number, offset?: number, length?: number): Promise<void> {
    const from = size(offset, "the offset", 0);
    const count = size(length, "the size", Math.max(0, this.size - from));
    if (this.mapState !== "unmapped") throw operationError("the buffer is mapped already");
    begin(this.device);
    putWord(this.__js2b_id);
    putWord(whole(mode, "the mode"));
    putSize(from);
    putSize(count);
    const isMapped = perform("mapBuffer") === 1;
    collectErrors();
    if (!isMapped) throw operationError("the buffer cannot be mapped this way");
    this.map(from, from + count, mode === GPUMapMode.WRITE);
  }

  getMappedRange(offset?: number, length?: number): ArrayBuffer {
    const from = size(offset, "the offset", 0);
    const count = size(length, "the size", Math.max(0, this.size - from));
    const end = from + count;
    const { mapped } = this;
    if (this.mapState !== "mapped") throw operationError("the buffer is not mapped");
    if (from % 8 !== 0 || count % 4 !== 0 || from < mapped.from || end > mapped.end)
      throw operationError(
        "the range must be inside the mapped one, start at a multiple of 8 and be a multiple of 4 long",
      );
    if (this.ranges.some((other) => from < other.from + other.bytes.byteLength && other.from < end))
      throw operationError("the range overlaps one that the program has already");
    begin(this.__js2b_id);
    putSize(from);
    putSize(count);
    perform("readMapped");
    const bytes = takeBytes(count).buffer as ArrayBuffer;
    this.ranges.push({ from, bytes });
    return bytes;
  }

  unmap(): void {
    if (this.mapState !== "mapped") return;
    for (const { from, bytes } of this.ranges) {
      if (this.mapped.writes) {
        begin(this.__js2b_id);
        putSize(from);
        putBytes(new Uint8Array(bytes));
        perform("writeMapped");
      }
      // The program's array ends with the mapping.
      (bytes as ArrayBuffer & { transfer(length: number): ArrayBuffer }).transfer(0);
    }
    this.ranges = [];
    this.mapState = "unmapped";
    begin(this.__js2b_id);
    checked("unmapBuffer");
  }

  destroy(): void {
    this.unmap();
    begin(this.__js2b_id);
    checked("destroyBuffer");
  }
}
