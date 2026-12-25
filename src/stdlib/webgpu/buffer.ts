// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9529) `GPUBuffer`. What the program maps is a copy: read when it is asked for, written back by `unmap`. */
import type { DeviceState } from "./errors.js";
import { takeBytes, wide } from "./request.js";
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
  /** Without it the graphics library has no bytes for the buffer. */
  private readonly isValid: boolean;
  isDestroyed = false;

  constructor(
    private readonly device: DeviceState,
    descriptor: BufferDescriptor,
  ) {
    this.size = size(descriptor.size, "the size of a buffer");
    this.usage = whole(descriptor.usage, "the usage of a buffer");
    this.label = String(descriptor.label ?? "");
    const isMapped = descriptor.mappedAtCreation === true;
    if (isMapped && this.size % 4 !== 0)
      throw new RangeError("the size of a buffer that is mapped at creation must be a multiple of 4");
    const operands = [device.id, this.label, ...wide(this.size), this.usage, isMapped ? 1 : 0];
    const { answer, isValid } = device.run("createBuffer", operands);
    this.__js2b_id = answer;
    this.isValid = isValid;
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
    const access = whole(mode, "the mode");
    if (this.mapState !== "unmapped") throw operationError("the buffer is mapped already");
    const operands = [this.device.id, this.__js2b_id, access, ...wide(from), ...wide(count)];
    if (this.device.run("mapBuffer", operands).answer !== 1)
      throw operationError("the buffer cannot be mapped this way");
    this.map(from, from + count, access === GPUMapMode.WRITE);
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
    const isRead =
      this.isValid && this.device.run("readMapped", [this.__js2b_id, ...wide(from), ...wide(count)]).isValid;
    const bytes = isRead ? (takeBytes(count).buffer as ArrayBuffer) : new ArrayBuffer(count);
    this.ranges.push({ from, bytes });
    return bytes;
  }

  unmap(): void {
    if (this.mapState !== "mapped") return;
    for (const { from, bytes } of this.ranges) {
      if (this.mapped.writes && this.isValid)
        this.device.run("writeMapped", [this.__js2b_id, ...wide(from), new Uint8Array(bytes)]);
      // The program's array ends with the mapping.
      (bytes as ArrayBuffer & { transfer(length: number): ArrayBuffer }).transfer(0);
    }
    this.ranges = [];
    this.mapState = "unmapped";
    if (this.isValid) this.device.run("unmapBuffer", [this.__js2b_id]);
  }

  destroy(): void {
    this.unmap();
    this.isDestroyed = true;
    this.device.run("destroyBuffer", [this.__js2b_id]);
  }
}
