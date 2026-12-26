// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9529) What a program records for the graphics processor, and the queue that takes it. */
import { GPUBuffer } from "./buffer.js";
import type { DeviceState, Outcome } from "./errors.js";
import { GPUBindGroup, GPUComputePipeline } from "./pipelines.js";
import { type Operand, wide } from "./request.js";
import { type Labeled, bytesOf, needs, refuse, size, whole } from "./values.js";

const bufferOf = (value: unknown): GPUBuffer => needs(value, GPUBuffer, "the buffer");

export class GPUCommandBuffer {
  __js2b_isSubmitted = false;
  constructor(
    readonly __js2b_id: number,
    public label: string,
    /** `undefined` where recording them had an error. */
    readonly __js2b_buffers: ReadonlySet<GPUBuffer> | undefined,
  ) {}
}

/** Records until its last operation, and knows the buffers that the commands use. */
class Recorder {
  protected isEnded = false;
  constructor(
    protected readonly device: DeviceState,
    protected readonly id: number,
    public label: string,
    protected readonly buffers: Set<GPUBuffer>,
  ) {}

  protected record(operation: string, operands: readonly Operand[] = []): Outcome {
    if (!this.isEnded) return this.device.run(operation, [this.id, ...operands]);
    this.device.report("validation", "nothing can be recorded after the end");
    return { answer: 0, isValid: false };
  }
  protected finishWith(operation: string, operands?: readonly Operand[]): Outcome {
    const outcome = this.record(operation, operands);
    this.isEnded = true;
    return outcome;
  }
}

export class GPUComputePassEncoder extends Recorder {
  setPipeline(pipeline: GPUComputePipeline): void {
    this.record("setPipeline", [needs(pipeline, GPUComputePipeline, "the pipeline").__js2b_id]);
  }

  setBindGroup(
    index: number,
    group: GPUBindGroup | null | undefined,
    dynamicOffsets: Iterable<number> = [],
    start?: number,
    count?: number,
  ): void {
    const all = [...dynamicOffsets];
    const from = size(start, "the start of the dynamic offsets", 0);
    const end = from + size(count, "the number of dynamic offsets", Math.max(0, all.length - from));
    if (end > all.length) throw new RangeError("the dynamic offsets must be inside the array");
    const offsets = all.slice(from, end).map((offset) => whole(offset, "a dynamic offset"));
    const bound = group ? needs(group, GPUBindGroup, "the bind group") : undefined;
    for (const buffer of bound?.__js2b_buffers ?? []) this.buffers.add(buffer);
    const operands = [whole(index, "the index of a bind group"), bound?.__js2b_id ?? 0, offsets.length, ...offsets];
    this.record("setBindGroup", operands);
  }

  dispatchWorkgroups(x: number, y?: number, z?: number): void {
    this.record("dispatch", [
      whole(x, "the number of workgroups"),
      whole(y, "the number of workgroups", 1),
      whole(z, "the number of workgroups", 1),
    ]);
  }

  dispatchWorkgroupsIndirect(buffer: GPUBuffer, offset: number): void {
    this.buffers.add(bufferOf(buffer));
    this.record("dispatchIndirect", [buffer.__js2b_id, ...wide(size(offset, "the offset"))]);
  }

  end(): void {
    this.finishWith("endPass");
  }
}

export class GPUCommandEncoder extends Recorder {
  constructor(device: DeviceState, descriptor?: Labeled | null) {
    const label = String(descriptor?.label ?? "");
    super(device, device.create("createCommandEncoder", label), label, new Set());
  }

  beginComputePass(descriptor?: (Labeled & { readonly timestampWrites?: unknown }) | null): GPUComputePassEncoder {
    if (descriptor?.timestampWrites !== undefined) refuse("measurements of time");
    const label = String(descriptor?.label ?? "");
    const pass = this.record("beginComputePass", [label]).answer;
    return new GPUComputePassEncoder(this.device, pass, label, this.buffers);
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
    const target = bufferOf(isShort ? second : third);
    const to = isShort ? 0 : size(fourth, "the destination's offset");
    const count = size(isShort ? third : fifth, "the size", Math.max(0, bufferOf(source).size - from));
    this.buffers.add(source).add(target);
    this.record("copyBuffer", [source.__js2b_id, ...wide(from), target.__js2b_id, ...wide(to), ...wide(count)]);
  }

  clearBuffer(buffer: GPUBuffer, offset?: number, length?: number): void {
    const from = size(offset, "the offset", 0);
    const count = size(length, "the size", Math.max(0, bufferOf(buffer).size - from));
    this.buffers.add(buffer);
    this.record("clearBuffer", [buffer.__js2b_id, ...wide(from), ...wide(count)]);
  }

  finish(descriptor?: Labeled | null): GPUCommandBuffer {
    const label = String(descriptor?.label ?? "");
    const { answer, isValid } = this.finishWith("finish", [label]);
    return new GPUCommandBuffer(answer, label, isValid ? this.buffers : undefined);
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

/** Why the graphics library, which would stop the program, must not get the commands. */
function faultOf({ __js2b_buffers: buffers, __js2b_isSubmitted: isSubmitted }: GPUCommandBuffer): string | undefined {
  if (!buffers) return "commands to submit had an error when they were recorded";
  if (isSubmitted) return "commands can be submitted once";
  for (const { isDestroyed, mapState } of buffers) {
    if (isDestroyed) return "commands to submit use a buffer that was destroyed";
    if (mapState !== "unmapped") return "commands to submit use a buffer that is mapped";
  }
  return undefined;
}

export class GPUQueue {
  label = "";
  constructor(private readonly device: DeviceState) {}

  submit(commands: Iterable<GPUCommandBuffer>): void {
    const list = [...commands].map((one) => needs(one, GPUCommandBuffer, "the command buffer"));
    const isTwice = new Set(list).size < list.length;
    const fault = isTwice ? "commands can be submitted once" : list.map(faultOf).find((text) => text !== undefined);
    for (const one of list) one.__js2b_isSubmitted = true;
    if (this.device.isLost) return;
    if (fault !== undefined) this.device.report("validation", fault);
    else this.device.run("submit", [this.device.id, list.length, ...list.map(({ __js2b_id }) => __js2b_id)]);
  }

  writeBuffer(
    buffer: GPUBuffer,
    offset: number,
    data: ArrayBuffer | ArrayBufferView,
    dataOffset?: number,
    count?: number,
  ): void {
    const to = wide(size(offset, "the buffer's offset"));
    this.device.run("writeBuffer", [
      this.device.id,
      bufferOf(buffer).__js2b_id,
      ...to,
      bytesOf(data, dataOffset, count),
    ]);
  }

  /** The program waits here for the graphics processor, and not in a later turn. */
  async onSubmittedWorkDone(): Promise<void> {
    this.device.run("waitForQueue", [this.device.id]);
  }

  writeTexture(): never {
    return refuse("textures");
  }
}
