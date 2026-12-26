// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9529) Shaders, and what binds buffers to them. */
import { GPUBuffer } from "./buffer.js";
import type { DeviceState } from "./errors.js";
import { type Operand, wide } from "./request.js";
import { type Labeled, needs, refuse, size, whole } from "./values.js";

export const GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };

export interface ModuleDescriptor extends Labeled {
  readonly code: string;
}

export class GPUShaderModule {
  readonly __js2b_id: number;
  label: string;
  constructor(device: DeviceState, { label = "", code }: ModuleDescriptor) {
    this.label = String(label);
    this.__js2b_id = device.create("createShaderModule", this.label, [String(code)]);
  }
  getCompilationInfo(): never {
    return refuse("messages of a shader's compiler of their own: an error scope has its errors");
  }
}

/** The numbers of `webgpu.h`. */
const BUFFER_KINDS: Readonly<Record<string, number>> = { uniform: 2, storage: 3, "read-only-storage": 4 };

interface LayoutEntry {
  readonly binding: number;
  readonly visibility: number;
  readonly buffer?: { readonly type?: string; readonly hasDynamicOffset?: boolean; readonly minBindingSize?: number };
}
export interface LayoutDescriptor extends Labeled {
  readonly entries: Iterable<LayoutEntry>;
}

export class GPUBindGroupLayout {
  constructor(
    readonly __js2b_id: number,
    public label: string,
  ) {}
}

function layoutEntry({ binding, visibility, buffer }: LayoutEntry): readonly Operand[] {
  if (buffer === undefined) return refuse("bindings but those of buffers");
  const kind = BUFFER_KINDS[buffer.type ?? "uniform"];
  if (kind === undefined) throw new TypeError(`'${buffer.type}' is no kind of buffer binding`);
  return [
    whole(binding, "the number of a binding"),
    whole(visibility, "the visibility of a binding"),
    kind,
    buffer.hasDynamicOffset === true ? 1 : 0,
    ...wide(size(buffer.minBindingSize, "the least size of a binding", 0)),
  ];
}
export function bindGroupLayout(device: DeviceState, { label = "", entries }: LayoutDescriptor): GPUBindGroupLayout {
  const list = [...entries].map(layoutEntry);
  const text = String(label);
  return new GPUBindGroupLayout(device.create("createBindGroupLayout", text, [list.length, ...list.flat()]), text);
}

export interface PipelineLayoutDescriptor extends Labeled {
  readonly bindGroupLayouts: Iterable<GPUBindGroupLayout | null | undefined>;
}

export class GPUPipelineLayout {
  readonly __js2b_id: number;
  label: string;
  constructor(device: DeviceState, { label = "", bindGroupLayouts }: PipelineLayoutDescriptor) {
    const list = [...bindGroupLayouts].map((layout) =>
      layout ? needs(layout, GPUBindGroupLayout, "the layout of a bind group").__js2b_id : 0,
    );
    this.label = String(label);
    this.__js2b_id = device.create("createPipelineLayout", this.label, [list.length, ...list]);
  }
}

interface BufferBinding {
  readonly buffer: GPUBuffer;
  readonly offset?: number;
  readonly size?: number;
}
export interface BindGroupDescriptor extends Labeled {
  readonly layout: GPUBindGroupLayout;
  readonly entries: Iterable<{ readonly binding: number; readonly resource: GPUBuffer | BufferBinding }>;
}

export class GPUBindGroup {
  readonly __js2b_id: number;
  label: string;
  readonly __js2b_buffers: readonly GPUBuffer[];
  constructor(device: DeviceState, { label = "", layout, entries }: BindGroupDescriptor) {
    const buffers: GPUBuffer[] = [];
    const list = [...entries].map(({ binding, resource }) => {
      const bound: BufferBinding = resource instanceof GPUBuffer ? { buffer: resource } : resource;
      const { buffer } = bound ?? {};
      if (!(buffer instanceof GPUBuffer)) return refuse("bindings but those of buffers");
      buffers.push(buffer);
      const from = size(bound.offset, "the offset of a binding", 0);
      const length = size(bound.size, "the size of a binding", Math.max(0, buffer.size - from));
      return [whole(binding, "the number of a binding"), buffer.__js2b_id, ...wide(from), ...wide(length)];
    });
    const { __js2b_id } = needs(layout, GPUBindGroupLayout, "the layout of a bind group");
    this.label = String(label);
    this.__js2b_buffers = buffers;
    this.__js2b_id = device.create("createBindGroup", this.label, [__js2b_id, list.length, ...list.flat()]);
  }
}

export interface ComputePipelineDescriptor extends Labeled {
  readonly layout: GPUPipelineLayout | "auto";
  readonly compute: {
    readonly module: GPUShaderModule;
    readonly entryPoint?: string;
    readonly constants?: Readonly<Record<string, number>>;
  };
}

export class GPUComputePipeline {
  readonly __js2b_id: number;
  label: string;
  constructor(
    private readonly device: DeviceState,
    { label = "", layout, compute }: ComputePipelineDescriptor,
  ) {
    const { module, entryPoint, constants = {} } = compute;
    const values = Object.keys(constants).map((name) => [
      name,
      new Uint8Array(new Float64Array([Number(constants[name])]).buffer),
    ]);
    this.label = String(label);
    this.__js2b_id = device.create("createComputePipeline", this.label, [
      layout === "auto" ? 0 : needs(layout, GPUPipelineLayout, "the layout of a pipeline").__js2b_id,
      needs(module, GPUShaderModule, "the module of a pipeline").__js2b_id,
      entryPoint === undefined ? 0 : 1,
      String(entryPoint ?? ""),
      values.length,
      ...values.flat(),
    ]);
  }

  getBindGroupLayout(index: number): GPUBindGroupLayout {
    const operands = [this.__js2b_id, whole(index, "the index of a bind group")];
    return new GPUBindGroupLayout(this.device.run("getBindGroupLayout", operands).answer, "");
  }
}
