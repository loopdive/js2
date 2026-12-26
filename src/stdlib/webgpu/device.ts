// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9529) `navigator.gpu`: the way to a graphics processor, and the device that makes everything else. */
import { type BufferDescriptor, GPUBuffer } from "./buffer.js";
import { GPUCommandEncoder, GPUQueue } from "./commands.js";
import { DeviceState, GPUError, type Listener, collectErrors } from "./errors.js";
import {
  type BindGroupDescriptor,
  type ComputePipelineDescriptor,
  GPUBindGroup,
  type GPUBindGroupLayout,
  GPUComputePipeline,
  GPUPipelineLayout,
  GPUShaderModule,
  type LayoutDescriptor,
  type ModuleDescriptor,
  type PipelineLayoutDescriptor,
  bindGroupLayout,
} from "./pipelines.js";
import { type Operand, perform, takeSize, takeText, takeWord, wide } from "./request.js";
import { type Labeled, operationError, refuse, size } from "./values.js";

/** The names of limits and features by their numbers; the compiler writes them (`webgpu-abi.ts`). */
declare const LIMITS: readonly string[];
declare const FEATURES: readonly string[];

type AdapterInfo = Readonly<Record<string, string | boolean>>;

function adapterInfo(adapter: number): AdapterInfo {
  perform("adapterInfo", [adapter]);
  return {
    vendor: takeText(),
    architecture: takeText(),
    device: takeText(),
    description: takeText(),
    isFallbackAdapter: takeWord() === 1,
  };
}

/** What an adapter or a device can do. */
interface Abilities {
  readonly features: ReadonlySet<string>;
  readonly limits: Readonly<Record<string, number>>;
}

function abilitiesOf(id: number, isDevice: boolean): Abilities {
  perform("abilities", [isDevice ? 1 : 0, id]);
  const features = new Set<string>();
  for (const name of FEATURES) if (takeWord() === 1) features.add(name);
  const limits: Record<string, number> = {};
  for (const name of LIMITS) limits[name] = takeSize();
  return { features, limits };
}

interface DeviceDescriptor extends Labeled {
  readonly requiredFeatures?: Iterable<string>;
  readonly requiredLimits?: Readonly<Record<string, number | undefined>>;
}

export class GPUDevice {
  readonly features: Abilities["features"];
  readonly limits: Abilities["limits"];
  readonly queue: GPUQueue;
  readonly lost: Promise<{ readonly reason: string; readonly message: string }>;
  private readonly state: DeviceState;
  private lose: () => void = () => {};

  constructor(
    id: number,
    readonly adapterInfo: AdapterInfo,
    public label: string,
  ) {
    const { features, limits } = abilitiesOf(id, true);
    this.features = features;
    this.limits = limits;
    this.state = new DeviceState(id);
    this.queue = new GPUQueue(this.state);
    this.lost = new Promise((resolve) => {
      this.lose = () => resolve({ reason: "destroyed", message: "the program destroyed the device" });
    });
  }

  createBuffer(descriptor: BufferDescriptor): GPUBuffer {
    return new GPUBuffer(this.state, descriptor);
  }
  createShaderModule(descriptor: ModuleDescriptor): GPUShaderModule {
    return new GPUShaderModule(this.state, descriptor);
  }
  createBindGroupLayout(descriptor: LayoutDescriptor): GPUBindGroupLayout {
    return bindGroupLayout(this.state, descriptor);
  }
  createPipelineLayout(descriptor: PipelineLayoutDescriptor): GPUPipelineLayout {
    return new GPUPipelineLayout(this.state, descriptor);
  }
  createBindGroup(descriptor: BindGroupDescriptor): GPUBindGroup {
    return new GPUBindGroup(this.state, descriptor);
  }
  createComputePipeline(descriptor: ComputePipelineDescriptor): GPUComputePipeline {
    return new GPUComputePipeline(this.state, descriptor);
  }
  /** Unlike `createComputePipeline`, an error is the promise's and not the device's. */
  async createComputePipelineAsync(descriptor: ComputePipelineDescriptor): Promise<GPUComputePipeline> {
    this.state.push("validation");
    this.state.push("internal");
    let pipeline: GPUComputePipeline;
    let error: GPUError | null;
    try {
      pipeline = new GPUComputePipeline(this.state, descriptor);
    } finally {
      const internal = this.state.scopes.pop()!.error;
      error = this.state.scopes.pop()!.error ?? internal;
    }
    if (error === null) return pipeline;
    const failure = new Error(error.message);
    failure.name = "GPUPipelineError";
    throw failure;
  }
  createCommandEncoder(descriptor?: Labeled | null): GPUCommandEncoder {
    return new GPUCommandEncoder(this.state, descriptor);
  }

  pushErrorScope(filter: string): void {
    this.state.push(filter);
  }
  async popErrorScope(): Promise<GPUError | null> {
    const scope = this.state.scopes.pop();
    if (scope === undefined) throw operationError("there is no error scope to leave");
    return scope.error;
  }
  get onuncapturederror() {
    return this.state.handler;
  }
  set onuncapturederror(handler: Listener | null) {
    this.state.handler = handler;
  }
  addEventListener(type: string, listener: Listener): void {
    if (type === "uncapturederror") this.state.listeners.push(listener);
  }
  removeEventListener(type: string, listener: Listener): void {
    const at = type === "uncapturederror" ? this.state.listeners.indexOf(listener) : -1;
    if (at >= 0) this.state.listeners.splice(at, 1);
  }

  destroy(): void {
    this.state.run("destroyDevice", [this.state.id]);
    this.state.isLost = true;
    this.lose();
  }

  createTexture(): never {
    return refuse("textures");
  }
  createSampler(): never {
    return refuse("textures");
  }
  createRenderPipeline(): never {
    return refuse("render pipelines");
  }
  createRenderPipelineAsync(): never {
    return refuse("render pipelines");
  }
  createRenderBundleEncoder(): never {
    return refuse("render pipelines");
  }
  createQuerySet(): never {
    return refuse("queries");
  }
}

export class GPUAdapter {
  readonly info: AdapterInfo;
  readonly features: Abilities["features"];
  readonly limits: Abilities["limits"];

  constructor(readonly __js2b_id: number) {
    const { features, limits } = abilitiesOf(__js2b_id, false);
    this.info = adapterInfo(__js2b_id);
    this.features = features;
    this.limits = limits;
  }

  async requestDevice(descriptor?: DeviceDescriptor | null): Promise<GPUDevice> {
    const { requiredFeatures = [], requiredLimits = {} } = descriptor ?? {};
    const label = String(descriptor?.label ?? "");
    const features = [...requiredFeatures];
    const missing = features.find((name) => !this.features.has(name));
    if (missing !== undefined) throw new TypeError(`the adapter does not have the feature '${missing}'`);
    const limits: Operand[][] = [];
    for (const name of Object.keys(requiredLimits)) {
      const value = requiredLimits[name];
      if (value === undefined) continue;
      if (!LIMITS.includes(name)) throw operationError(`'${name}' is no limit of WebGPU`);
      limits.push([LIMITS.indexOf(name), ...wide(size(value, `the limit '${name}'`))]);
    }
    const numbers = features.map((name) => FEATURES.indexOf(name));
    const operands = [this.__js2b_id, label, numbers.length, ...numbers, limits.length, ...limits.flat()];
    const id = perform("requestDevice", operands);
    const error = collectErrors();
    if (id === 0) throw operationError(error ?? "the adapter gives no device");
    return new GPUDevice(id, this.info, label);
  }
}

const POWER = ["", "low-power", "high-performance"];

export const gpu = {
  wgslLanguageFeatures: new Set<string>(),

  /** `null` where the machine has no graphics processor that the library can use. */
  async requestAdapter(
    options?: { readonly powerPreference?: string; readonly forceFallbackAdapter?: boolean } | null,
  ): Promise<GPUAdapter | null> {
    const power = POWER.indexOf(options?.powerPreference ?? "");
    if (power < 0) throw new TypeError(`'${options?.powerPreference}' is no power preference`);
    const id = perform("requestAdapter", [power, options?.forceFallbackAdapter === true ? 1 : 0]);
    collectErrors();
    return id === 0 ? null : new GPUAdapter(id);
  },
};
