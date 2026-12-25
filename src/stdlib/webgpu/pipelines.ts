// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9380) Shaders, and what binds buffers to them. */
import { GPUBuffer } from "./buffer.js";
import { checked } from "./errors.js";
import { putNumber, putSize, putText, putWord, begin } from "./request.js";
import { type Labeled, refuse, size, whole } from "./values.js";

export const GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };

export interface ModuleDescriptor extends Labeled {
  readonly code: string;
}

export class GPUShaderModule {
  readonly __js2b_id: number;
  label: string;
  constructor(device: number, { label = "", code }: ModuleDescriptor) {
    this.label = String(label);
    begin(device);
    putText(this.label);
    putText(String(code));
    this.__js2b_id = checked("createShaderModule");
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

export function bindGroupLayout(device: number, { label = "", entries }: LayoutDescriptor): GPUBindGroupLayout {
  const list = [...entries];
  begin(device);
  putText(String(label));
  putWord(list.length);
  for (const { binding, visibility, buffer } of list) {
    if (buffer === undefined) return refuse("bindings but those of buffers");
    const kind = BUFFER_KINDS[buffer.type ?? "uniform"];
    if (kind === undefined) throw new TypeError(`'${buffer.type}' is no kind of buffer binding`);
    putWord(whole(binding, "the number of a binding"));
    putWord(whole(visibility, "the visibility of a binding"));
    putWord(kind);
    putWord(buffer.hasDynamicOffset === true ? 1 : 0);
    putSize(size(buffer.minBindingSize, "the least size of a binding", 0));
  }
  return new GPUBindGroupLayout(checked("createBindGroupLayout"), String(label));
}

export interface PipelineLayoutDescriptor extends Labeled {
  readonly bindGroupLayouts: Iterable<GPUBindGroupLayout | null | undefined>;
}

export class GPUPipelineLayout {
  readonly __js2b_id: number;
  label: string;
  constructor(device: number, { label = "", bindGroupLayouts }: PipelineLayoutDescriptor) {
    const list = [...bindGroupLayouts];
    this.label = String(label);
    begin(device);
    putText(this.label);
    putWord(list.length);
    for (const layout of list) putWord(layout?.__js2b_id ?? 0);
    this.__js2b_id = checked("createPipelineLayout");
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
  constructor(device: number, { label = "", layout, entries }: BindGroupDescriptor) {
    const list = [...entries].map(({ binding, resource }) => {
      const bound: BufferBinding = resource instanceof GPUBuffer ? { buffer: resource } : resource;
      if (!(bound?.buffer instanceof GPUBuffer)) return refuse("bindings but those of buffers");
      const from = size(bound.offset, "the offset of a binding", 0);
      return {
        number: whole(binding, "the number of a binding"),
        buffer: bound.buffer,
        from,
        length: size(bound.size, "the size of a binding", Math.max(0, bound.buffer.size - from)),
      };
    });
    this.label = String(label);
    begin(device);
    putText(this.label);
    putWord(layout.__js2b_id);
    putWord(list.length);
    for (const { number, buffer, from, length } of list) {
      putWord(number);
      putWord(buffer.__js2b_id);
      putSize(from);
      putSize(length);
    }
    this.__js2b_id = checked("createBindGroup");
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
  constructor(device: number, { label = "", layout, compute }: ComputePipelineDescriptor) {
    if (layout !== "auto" && !(layout instanceof GPUPipelineLayout))
      throw new TypeError("the layout of a pipeline must be a GPUPipelineLayout or 'auto'");
    const { module, entryPoint, constants = {} } = compute;
    const names = Object.keys(constants);
    this.label = String(label);
    begin(device);
    putText(this.label);
    putWord(layout === "auto" ? 0 : layout.__js2b_id);
    putWord(module.__js2b_id);
    putWord(entryPoint === undefined ? 0 : 1);
    putText(String(entryPoint ?? ""));
    putWord(names.length);
    for (const name of names) {
      putText(name);
      putNumber(Number(constants[name]));
    }
    this.__js2b_id = checked("createComputePipeline");
  }

  getBindGroupLayout(index: number): GPUBindGroupLayout {
    begin(this.__js2b_id);
    putWord(whole(index, "the index of a bind group"));
    return new GPUBindGroupLayout(checked("getBindGroupLayout"), "");
  }
}
