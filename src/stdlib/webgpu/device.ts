// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9380) `navigator.gpu`: the way to a graphics processor, and the device that makes everything else. */
import { type BufferDescriptor, GPUBuffer } from "./buffer.js";
import { GPUCommandEncoder, GPUQueue } from "./commands.js";
import { ErrorSink, GPUError, collectErrors, sinks } from "./errors.js";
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
import { perform, putSize, putText, putWord, takeSize, takeText, takeWord, begin } from "./request.js";
import { type Labeled, operationError, refuse, size } from "./values.js";

/** The names of limits and features by their numbers; the compiler writes them (`webgpu-abi.ts`). */
declare const LIMITS: readonly string[];
declare const FEATURES: readonly string[];

type AdapterInfo = Readonly<Record<string, string | boolean>>;

function adapterInfo(adapter: number): AdapterInfo {
  begin(adapter);
  perform("adapterInfo");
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
  begin(isDevice ? 1 : 0);
  putWord(id);
  perform("abilities");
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

class GPUDevice {
  readonly features: Abilities["features"];
  readonly limits: Abilities["limits"];
  readonly queue: GPUQueue;
  readonly lost: Promise<{ readonly reason: string; readonly message: string }>;
  private readonly errors = new ErrorSink();
  private lose: () => void = () => {};

  constructor(
    readonly __js2b_id: number,
    readonly adapterInfo: AdapterInfo,
    public label: string,
  ) {
    const { features, limits } = abilitiesOf(__js2b_id, true);
    this.features = features;
    this.limits = limits;
    this.queue = new GPUQueue(__js2b_id);
    this.lost = new Promise((resolve) => {
      this.lose = () => resolve({ reason: "destroyed", message: "the program destroyed the device" });
    });
    sinks.set(__js2b_id, this.errors);
  }

  createBuffer(descriptor: BufferDescriptor): GPUBuffer {
    return new GPUBuffer(this.__js2b_id, descriptor);
  }
  createShaderModule(descriptor: ModuleDescriptor): GPUShaderModule {
    return new GPUShaderModule(this.__js2b_id, descriptor);
  }
  createBindGroupLayout(descriptor: LayoutDescriptor): GPUBindGroupLayout {
    return bindGroupLayout(this.__js2b_id, descriptor);
  }
  createPipelineLayout(descriptor: PipelineLayoutDescriptor): GPUPipelineLayout {
    return new GPUPipelineLayout(this.__js2b_id, descriptor);
  }
  createBindGroup(descriptor: BindGroupDescriptor): GPUBindGroup {
    return new GPUBindGroup(this.__js2b_id, descriptor);
  }
  createComputePipeline(descriptor: ComputePipelineDescriptor): GPUComputePipeline {
    return new GPUComputePipeline(this.__js2b_id, descriptor);
  }
  /** Unlike `createComputePipeline`, an error is the promise's and not the device's. */
  async createComputePipelineAsync(descriptor: ComputePipelineDescriptor): Promise<GPUComputePipeline> {
    this.errors.push("validation");
    this.errors.push("internal");
    let pipeline: GPUComputePipeline;
    let error: GPUError | null;
    try {
      pipeline = new GPUComputePipeline(this.__js2b_id, descriptor);
    } finally {
      const internal = this.errors.scopes.pop()!.error;
      error = this.errors.scopes.pop()!.error ?? internal;
    }
    if (error === null) return pipeline;
    const failure = new Error(error.message);
    failure.name = "GPUPipelineError";
    throw failure;
  }
  createCommandEncoder(descriptor?: Labeled): GPUCommandEncoder {
    return new GPUCommandEncoder(this.__js2b_id, descriptor);
  }

  pushErrorScope(filter: string): void {
    this.errors.push(filter);
  }
  async popErrorScope(): Promise<GPUError | null> {
    const scope = this.errors.scopes.pop();
    if (scope === undefined) throw operationError("there is no error scope to leave");
    return scope.error;
  }
  get onuncapturederror() {
    return this.errors.handler;
  }
  set onuncapturederror(handler: ErrorSink["handler"]) {
    this.errors.handler = handler;
  }
  addEventListener(type: string, listener: ErrorSink["listeners"][number]): void {
    if (type === "uncapturederror") this.errors.listeners.push(listener);
  }
  removeEventListener(type: string, listener: ErrorSink["listeners"][number]): void {
    const at = type === "uncapturederror" ? this.errors.listeners.indexOf(listener) : -1;
    if (at >= 0) this.errors.listeners.splice(at, 1);
  }

  destroy(): void {
    begin(this.__js2b_id);
    perform("destroyDevice");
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

class GPUAdapter {
  readonly info: AdapterInfo;
  readonly features: Abilities["features"];
  readonly limits: Abilities["limits"];

  constructor(readonly __js2b_id: number) {
    const { features, limits } = abilitiesOf(__js2b_id, false);
    this.info = adapterInfo(__js2b_id);
    this.features = features;
    this.limits = limits;
  }

  async requestDevice(descriptor: DeviceDescriptor = {}): Promise<GPUDevice> {
    const { label = "", requiredFeatures = [], requiredLimits = {} } = descriptor;
    const features = [...requiredFeatures];
    const missing = features.find((name) => !this.features.has(name));
    if (missing !== undefined) throw new TypeError(`the adapter does not have the feature '${missing}'`);
    const limits = Object.keys(requiredLimits).filter((name) => requiredLimits[name] !== undefined);
    const unknown = limits.find((name) => !LIMITS.includes(name));
    if (unknown !== undefined) throw operationError(`'${unknown}' is no limit of WebGPU`);
    begin(this.__js2b_id);
    putText(String(label));
    putWord(features.length);
    for (const name of features) putWord(FEATURES.indexOf(name));
    putWord(limits.length);
    for (const name of limits) {
      putWord(LIMITS.indexOf(name));
      putSize(size(requiredLimits[name], `the limit '${name}'`));
    }
    const id = perform("requestDevice");
    const error = collectErrors();
    if (id === 0) throw operationError(error ?? "the adapter gives no device");
    return new GPUDevice(id, this.info, String(label));
  }
}

const POWER = ["", "low-power", "high-performance"];

export const gpu = {
  wgslLanguageFeatures: new Set<string>(),

  /** `null` where the machine has no graphics processor that the library can use. */
  async requestAdapter(
    options: { readonly powerPreference?: string; readonly forceFallbackAdapter?: boolean } = {},
  ): Promise<GPUAdapter | null> {
    const power = POWER.indexOf(options.powerPreference ?? "");
    if (power < 0) throw new TypeError(`'${options.powerPreference}' is no power preference`);
    begin(power);
    putWord(options.forceFallbackAdapter === true ? 1 : 0);
    const id = perform("requestAdapter");
    collectErrors();
    return id === 0 ? null : new GPUAdapter(id);
  },
};
