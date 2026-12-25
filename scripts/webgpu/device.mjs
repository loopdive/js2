// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The device of a compiled CUDA program, for Node.js and browsers. All memory of the device is one buffer, in which an
 * address is a number of bytes. The program runs in a worker (`program.mjs`) and waits there for what it reads.
 */

/** The words before the arguments of a kernel: how many groups there are, and which of them is the first. */
const LAUNCH_WORDS = 6;
const ARGUMENTS_SIZE = 256;
const LAUNCHES_AT_ONCE = 64;

/** WebGPU copies whole words. */
function wholeWords(...numbers) {
  if (numbers.some((number) => number % 4))
    throw new Error("only whole words of 4 bytes, at addresses that are multiples of 4, can be written, copied or set");
}

const aligned = (size) => Math.ceil(size / 4) * 4;

export class Device {
  /** The words of the launches that are written down but not sent yet. */
  #arguments = new Uint8Array(LAUNCHES_AT_ONCE * ARGUMENTS_SIZE);
  #waiting = [];
  #pipelines = new Map();
  #modules = new Map();
  #failure;

  static async open(gpu, kernels) {
    const adapter = await gpu?.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) throw new Error("there is no GPU that WebGPU can use here");
    const names = [
      "maxBufferSize",
      "maxStorageBufferBindingSize",
      "maxComputeInvocationsPerWorkgroup",
      "maxComputeWorkgroupSizeX",
      "maxComputeWorkgroupSizeY",
      "maxComputeWorkgroupSizeZ",
      "maxComputeWorkgroupStorageSize",
      "maxComputeWorkgroupsPerDimension",
    ];
    const requiredLimits = Object.fromEntries(names.map((name) => [name, adapter.limits[name]]));
    return new Device(await adapter.requestDevice({ requiredLimits }), kernels, adapter.info);
  }

  constructor(device, kernels, info) {
    this.device = device;
    this.kernels = kernels;
    this.info = info;
    const { limits } = device;
    /** Addresses have 32 bits. */
    this.limit = Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize, 2 ** 32 - 4);
    this.buffer = this.#newBuffer(1 << 20);
    const { COMPUTE } = GPUShaderStage;
    this.layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: COMPUTE, buffer: { type: "storage" } },
        { binding: 1, visibility: COMPUTE, buffer: { type: "uniform", hasDynamicOffset: true } },
      ],
    });
    this.uniforms = device.createBuffer({
      size: this.#arguments.length,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.addEventListener("uncapturederror", ({ error }) => (this.#failure ??= error));
  }

  #newBuffer(size) {
    const { STORAGE, COPY_SRC, COPY_DST } = GPUBufferUsage;
    return this.device.createBuffer({ size, usage: STORAGE | COPY_SRC | COPY_DST });
  }

  /** Waits for each launch, and tells `hears` which kernel took how many milliseconds. */
  watch(hears) {
    const { launch } = Device.prototype;
    this.launch = async (index, words, sizes) => {
      await this.finish();
      const start = performance.now();
      launch.call(this, index, words, sizes);
      await this.finish();
      hears(this.kernels[index].name, performance.now() - start, sizes);
    };
  }

  /** Makes the memory at least that large. */
  reserve(size) {
    if (size > this.limit) return false;
    if (size <= this.buffer.size) return true;
    this.#send();
    const before = this.buffer;
    this.buffer = this.#newBuffer(aligned(Math.min(this.limit, Math.max(size, before.size * 1.5))));
    this.#now((commands) => commands.copyBufferToBuffer(before, 0, this.buffer, 0, before.size));
    this.binding = undefined;
    before.destroy();
    return true;
  }

  #now(write) {
    const commands = this.device.createCommandEncoder();
    write(commands);
    this.device.queue.submit([commands.finish()]);
  }

  write(to, bytes) {
    wholeWords(to, bytes.length);
    this.#send();
    this.device.queue.writeBuffer(this.buffer, to, bytes);
  }

  async read(from, bytes) {
    wholeWords(from);
    this.#send();
    const size = aligned(bytes.length);
    const { MAP_READ, COPY_DST } = GPUBufferUsage;
    const staging = this.device.createBuffer({ size, usage: MAP_READ | COPY_DST });
    this.#now((commands) => commands.copyBufferToBuffer(this.buffer, from, staging, 0, size));
    await staging.mapAsync(GPUMapMode.READ);
    bytes.set(new Uint8Array(staging.getMappedRange(), 0, bytes.length));
    staging.destroy();
    this.#check();
  }

  /** Within one buffer, WebGPU only copies by way of another. */
  copy(to, from, size) {
    wholeWords(to, from, size);
    this.#send();
    const between = this.#newBuffer(size);
    this.#now((commands) => {
      commands.copyBufferToBuffer(this.buffer, from, between, 0, size);
      commands.copyBufferToBuffer(between, 0, this.buffer, to, size);
    });
    between.destroy();
  }

  fill(to, byte, size) {
    wholeWords(to, size);
    this.#send();
    if (byte === 0) this.#now((commands) => commands.clearBuffer(this.buffer, to, size));
    else this.device.queue.writeBuffer(this.buffer, to, new Uint8Array(size).fill(byte));
  }

  async finish() {
    this.#send();
    await this.device.queue.onSubmittedWorkDone();
    this.#check();
  }

  #check() {
    if (this.#failure) throw new Error(`WebGPU: ${this.#failure.message}`);
  }

  /** `sizes`: the groups and the threads of one, each in three directions, and the bytes that a group shares. */
  launch(index, words, sizes) {
    const pipeline = this.#pipeline(index, sizes.slice(3));
    const most = this.device.limits.maxComputeWorkgroupsPerDimension;
    const [x, y, z] = sizes;
    if (y > most || z > most) throw new Error("a kernel is launched with too many groups");
    for (let first = 0; first < x; first += most) {
      if (this.#waiting.length === LAUNCHES_AT_ONCE) this.#send();
      const offset = this.#waiting.length * ARGUMENTS_SIZE;
      const to = new Uint32Array(this.#arguments.buffer, offset, ARGUMENTS_SIZE / 4);
      to.set([x, y, z, first, 0, 0]);
      to.set(words, LAUNCH_WORDS);
      this.#waiting.push({ pipeline, offset, groups: [Math.min(most, x - first), y, z] });
    }
  }

  #pipeline(index, [x, y, z, shared]) {
    const key = [index, x, y, z, shared].join();
    let pipeline = this.#pipelines.get(key);
    if (pipeline) return pipeline;
    const { device } = this;
    const { name, wgsl, groupMemory } = this.kernels[index];
    let module = this.#modules.get(index);
    if (!module) this.#modules.set(index, (module = device.createShaderModule({ label: name, code: wgsl })));
    const constants = { group_size_x: x, group_size_y: y, group_size_z: z };
    if (wgsl.includes("override group_words"))
      constants.group_words = Math.max(1, Math.ceil((groupMemory + shared) / 4));
    pipeline = device.createComputePipeline({
      label: name,
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
      compute: { module, constants },
    });
    this.#pipelines.set(key, pipeline);
    return pipeline;
  }

  /** Sends the launches that wait. Each sees what those before it have written. */
  #send() {
    if (this.#waiting.length === 0) return;
    const { device } = this;
    device.queue.writeBuffer(this.uniforms, 0, this.#arguments, 0, this.#waiting.length * ARGUMENTS_SIZE);
    this.binding ??= device.createBindGroup({
      layout: this.layout,
      entries: [
        { binding: 0, resource: { buffer: this.buffer } },
        { binding: 1, resource: { buffer: this.uniforms, size: ARGUMENTS_SIZE } },
      ],
    });
    this.#now((commands) => {
      const pass = commands.beginComputePass();
      for (const { pipeline, offset, groups } of this.#waiting) {
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, this.binding, [offset]);
        pass.dispatchWorkgroups(...groups);
      }
      pass.end();
    });
    this.#waiting = [];
  }

  /**
   * Does what the program in `worker` asks for, one after the other. `signal` is what the program sleeps on where it
   * wants an answer.
   */
  serve(worker, signal) {
    let before = Promise.resolve();
    const answer = (value) => {
      Atomics.store(signal, 1, value);
      Atomics.store(signal, 0, 1);
      Atomics.notify(signal, 0);
    };
    return new Promise((_, reject) => {
      const take = ({ ask, given }) => {
        if (ask === undefined) return;
        before = before.then(async () => {
          const result = await this[ask](...given);
          if (ask === "reserve" || ask === "read" || ask === "finish") answer(result === false ? 0 : 1);
        });
        before.catch(reject);
      };
      if (worker.on) worker.on("message", take);
      else worker.addEventListener("message", ({ data }) => take(data));
    });
  }
}

/** The functions of the device as a WebAssembly module imports them, in the worker. */
export function deviceImports(memoryOf, send, signal, limit) {
  const wait = (ask, ...given) => {
    Atomics.store(signal, 0, 0);
    send({ ask, given });
    Atomics.wait(signal, 0, 0);
    return Atomics.load(signal, 1);
  };
  const bytes = (at, size) => new Uint8Array(memoryOf(), at >>> 0, size >>> 0);
  const words = (at, count) => new Uint32Array(memoryOf(), at >>> 0, count).slice();
  return {
    limit: () => limit | 0,
    reserve: (size) => wait("reserve", size >>> 0),
    write: (to, from, size) => send({ ask: "write", given: [to >>> 0, bytes(from, size).slice()] }),
    read: (to, from, size) => {
      const found = new Uint8Array(new SharedArrayBuffer(size >>> 0));
      wait("read", from >>> 0, found);
      bytes(to, size).set(found);
    },
    copy: (to, from, size) => send({ ask: "copy", given: [to >>> 0, from >>> 0, size >>> 0] }),
    fill: (to, byte, size) => send({ ask: "fill", given: [to >>> 0, byte & 255, size >>> 0] }),
    launch: (kernel, args, count, sizes) =>
      send({ ask: "launch", given: [kernel, words(args, count), [...words(sizes, 7)]] }),
    finish: () => void wait("finish"),
  };
}
