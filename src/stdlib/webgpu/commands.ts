// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9380) What a program records for the graphics processor, and the queue that takes it. */
import type { GPUBuffer } from "./buffer.js";
import { checked, collectErrors } from "./errors.js";
import type { GPUBindGroup, GPUComputePipeline } from "./pipelines.js";
import { perform, putBytes, putSize, putText, putWord, begin } from "./request.js";
import { type Labeled, bytesOf, refuse, size, whole } from "./values.js";

export class GPUCommandBuffer {
  constructor(
    readonly __js2b_id: number,
    public label: string,
  ) {}
}

export class GPUComputePassEncoder {
  constructor(
    readonly __js2b_id: number,
    public label: string,
  ) {}

  setPipeline(pipeline: GPUComputePipeline): void {
    begin(this.__js2b_id);
    putWord(pipeline.__js2b_id);
    perform("setPipeline");
  }

  setBindGroup(
    index: number,
    group: GPUBindGroup | null,
    dynamicOffsets: ArrayLike<number> = [],
    start = 0,
    count = dynamicOffsets.length - start,
  ): void {
    if (start < 0 || count < 0 || start + count > dynamicOffsets.length)
      throw new RangeError("the dynamic offsets must be inside the array");
    begin(this.__js2b_id);
    putWord(whole(index, "the index of a bind group"));
    putWord(group?.__js2b_id ?? 0);
    putWord(count);
    for (let at = start; at < start + count; at++) putWord(whole(dynamicOffsets[at], "a dynamic offset"));
    perform("setBindGroup");
  }

  dispatchWorkgroups(x: number, y?: number, z?: number): void {
    begin(this.__js2b_id);
    putWord(whole(x, "the number of workgroups"));
    putWord(whole(y, "the number of workgroups", 1));
    putWord(whole(z, "the number of workgroups", 1));
    perform("dispatch");
  }

  dispatchWorkgroupsIndirect(buffer: GPUBuffer, offset: number): void {
    begin(this.__js2b_id);
    putWord(buffer.__js2b_id);
    putSize(size(offset, "the offset"));
    perform("dispatchIndirect");
  }

  end(): void {
    begin(this.__js2b_id);
    checked("endPass");
  }
}

export class GPUCommandEncoder {
  readonly __js2b_id: number;
  label: string;

  constructor(device: number, { label = "" }: Labeled = {}) {
    this.label = String(label);
    begin(device);
    putText(this.label);
    this.__js2b_id = checked("createCommandEncoder");
  }

  beginComputePass({
    label = "",
    timestampWrites,
  }: Labeled & { timestampWrites?: unknown } = {}): GPUComputePassEncoder {
    if (timestampWrites !== undefined) refuse("measurements of time");
    begin(this.__js2b_id);
    putText(String(label));
    return new GPUComputePassEncoder(checked("beginComputePass"), String(label));
  }

  copyBufferToBuffer(
    source: GPUBuffer,
    second: number | GPUBuffer,
    third?: number | GPUBuffer,
    fourth?: number,
    fifth?: number,
  ): void {
    // `(source, destination, size?)` copies from the start of one to the start of the other.
    const isShort = typeof second === "object";
    const from = isShort ? 0 : size(second, "the source's offset");
    const target = (isShort ? second : third) as GPUBuffer;
    const to = isShort ? 0 : size(fourth, "the destination's offset");
    const count = size(isShort ? third : fifth, "the size", Math.max(0, source.size - from));
    begin(this.__js2b_id);
    putWord(source.__js2b_id);
    putSize(from);
    putWord(target.__js2b_id);
    putSize(to);
    putSize(count);
    checked("copyBuffer");
  }

  clearBuffer(buffer: GPUBuffer, offset?: number, length?: number): void {
    const from = size(offset, "the offset", 0);
    begin(this.__js2b_id);
    putWord(buffer.__js2b_id);
    putSize(from);
    putSize(size(length, "the size", Math.max(0, buffer.size - from)));
    checked("clearBuffer");
  }

  finish({ label = "" }: Labeled = {}): GPUCommandBuffer {
    begin(this.__js2b_id);
    putText(String(label));
    return new GPUCommandBuffer(checked("finish"), String(label));
  }

  beginRenderPass(): never {
    return refuse("render passes");
  }
  copyBufferToTexture(): never {
    return refuse("textures");
  }
  copyTextureToBuffer(): never {
    return refuse("textures");
  }
  copyTextureToTexture(): never {
    return refuse("textures");
  }
  resolveQuerySet(): never {
    return refuse("queries");
  }
}

export class GPUQueue {
  label = "";
  constructor(readonly __js2b_device: number) {}

  submit(commands: Iterable<GPUCommandBuffer>): void {
    const list = [...commands];
    begin(this.__js2b_device);
    putWord(list.length);
    for (const { __js2b_id } of list) putWord(__js2b_id);
    checked("submit");
  }

  writeBuffer(
    buffer: GPUBuffer,
    offset: number,
    data: ArrayBuffer | ArrayBufferView,
    dataOffset?: number,
    count?: number,
  ): void {
    const bytes = bytesOf(data, dataOffset, count);
    begin(this.__js2b_device);
    putWord(buffer.__js2b_id);
    putSize(size(offset, "the buffer's offset"));
    putBytes(bytes);
    checked("writeBuffer");
  }

  /** The program waits here for the graphics processor, and not in a later turn. */
  async onSubmittedWorkDone(): Promise<void> {
    begin(this.__js2b_device);
    perform("waitForQueue");
    collectErrors();
  }

  writeTexture(): never {
    return refuse("textures");
  }
}
