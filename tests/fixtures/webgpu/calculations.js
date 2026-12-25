export {};
const say = (...parts) => console.log(parts.map(String).join(" "));
const caught = async (what, run) => {
  try {
    await run();
    say(what, "nothing");
  } catch (error) {
    say(what, error.name, String(error.message).split("\n")[0].slice(0, 90));
  }
};
const adapter = await navigator.gpu.requestAdapter({ powerPreference: "low-power" });
await caught("feature", () => adapter.requestDevice({ requiredFeatures: ["texture-compression-bc"] }));
await caught("limit name", () => adapter.requestDevice({ requiredLimits: { most: 1 } }));
await caught("limit", () => adapter.requestDevice({ requiredLimits: { maxBindGroups: 1e6 } }));
const device = await adapter.requestDevice({ label: "d", requiredLimits: { maxBufferSize: 300000000 } });
say(device.label, device.limits.maxBufferSize, device.features.has("core-features-and-limits"));
const { STORAGE, COPY_SRC, COPY_DST, MAP_READ, MAP_WRITE, UNIFORM, INDIRECT } = GPUBufferUsage;

// Made by hand: layouts, dynamic offsets, two groups, several passes, an indirect dispatch.
const COMPUTE = GPUShaderStage.COMPUTE;
const data = device.createBuffer({
  size: 64,
  usage: STORAGE | COPY_SRC | COPY_DST,
  mappedAtCreation: true,
  label: "data",
});
say(data.label, data.size, data.usage, data.mapState);
const first = data.getMappedRange(0, 32),
  second = data.getMappedRange(32);
new Uint32Array(first).set([1, 2, 3, 4, 5, 6, 7, 8]);
new Uint32Array(second).fill(100);
await caught("overlap", () => data.getMappedRange(8, 8));
data.unmap();
say(data.mapState, first.byteLength, second.byteLength);
await caught("unmapped", () => data.getMappedRange());
const factors = device.createBuffer({ size: 512, usage: UNIFORM | COPY_DST });
device.queue.writeBuffer(factors, 0, new Uint32Array([9, 9, 10, 0, 0, 0, 9]), 2, 4);
device.queue.writeBuffer(factors, 256, new DataView(new Uint32Array([0, 7, 0, 0, 0]).buffer, 4));
const layout = device.createBindGroupLayout({
  entries: [{ binding: 3, visibility: COMPUTE, buffer: { type: "storage" } }],
});
const dynamic = device.createBindGroupLayout({
  entries: new Set([{ binding: 0, visibility: COMPUTE, buffer: { hasDynamicOffset: true, minBindingSize: 16 } }]),
});
const module = device.createShaderModule({
  code: `/* ü€😀 */ @group(0) @binding(3) var<storage, read_write> data: array<u32>;
@group(1) @binding(0) var<uniform> factor: vec4u;
@compute @workgroup_size(1) fn scale(@builtin(global_invocation_id) id: vec3u) { data[id.x] *= factor.x; }
@compute @workgroup_size(1) fn next(@builtin(global_invocation_id) id: vec3u) { data[id.x + 8 * id.y] += 1; }`,
});
const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout, dynamic] });
const scale = await device.createComputePipelineAsync({
  layout: pipelineLayout,
  compute: { module, entryPoint: "scale" },
});
const next = device.createComputePipeline({ layout: pipelineLayout, compute: { module, entryPoint: "next" } });
const group = device.createBindGroup({ layout, entries: [{ binding: 3, resource: data }] });
const factor = device.createBindGroup({
  layout: dynamic,
  entries: [{ binding: 0, resource: { buffer: factors, size: 16 } }],
});
const indirect = device.createBuffer({ size: 16, usage: INDIRECT | COPY_DST });
device.queue.writeBuffer(indirect, 4, new Uint32Array([2, 1, 1]).buffer);
const encoder = device.createCommandEncoder({ label: "e" });
const pass = encoder.beginComputePass({ label: "p" });
pass.setPipeline(scale);
pass.setBindGroup(0, group);
pass.setBindGroup(1, factor, [0]);
pass.dispatchWorkgroups(3);
pass.setBindGroup(1, factor, new Uint32Array([5, 256, 5]), 1, 1);
pass.dispatchWorkgroupsIndirect(indirect, 4);
pass.setPipeline(next);
pass.dispatchWorkgroups(4, 2);
pass.end();
const read = device.createBuffer({ size: 128, usage: MAP_READ | COPY_DST });
encoder.copyBufferToBuffer(data, read, 64);
encoder.copyBufferToBuffer(data, 4, read, 64, 60);
encoder.clearBuffer(read, 120, 4);
device.queue.submit([encoder.finish()]);
await device.queue.onSubmittedWorkDone();
await read.mapAsync(GPUMapMode.READ, 64);
await caught("mapped", () => read.mapAsync(GPUMapMode.READ));
await caught("outside", () => read.getMappedRange(0, 8));
say([...new Uint32Array(read.getMappedRange(64))].join());
read.unmap();
await read.mapAsync(GPUMapMode.READ);
say([...new Uint32Array(read.getMappedRange(0, 64))].join());
read.unmap();

// Errors.
device.pushErrorScope("validation");
device.pushErrorScope("out-of-memory");
device.createBuffer({ size: 4, usage: MAP_READ | STORAGE });
say(await device.popErrorScope());
const error = await device.popErrorScope();
say(error instanceof GPUValidationError, error instanceof GPUError, error instanceof GPUInternalError);
await caught("scope", () => device.popErrorScope());
const heard = (event) => say(event.type, event.error instanceof GPUValidationError);
device.addEventListener("uncapturederror", heard);
device.onuncapturederror = () => say("handler");
device.createShaderModule({ code: "nonsense" });
say("before");
await null;
await null;
device.removeEventListener("uncapturederror", heard);
device.createShaderModule({ code: "nonsense" });
await null;
device.onuncapturederror = null;
await caught("async pipeline", () =>
  device.createComputePipelineAsync({ layout: "auto", compute: { module, entryPoint: "none" } }),
);
await caught("wrong map", () => factors.mapAsync(GPUMapMode.READ));
await caught("texture", () => device.createTexture({}));
await caught("render", () => device.createCommandEncoder().beginRenderPass({}));
await caught("layout", () => device.createBindGroupLayout({ entries: [{ binding: 0, visibility: 4, sampler: {} }] }));
await caught("negative", () => device.createBuffer({ size: -1, usage: 1 }));
await caught("bytes", () => device.queue.writeBuffer(data, 0, new Uint8Array(3)));
await caught("no bytes", () => device.queue.writeBuffer(data, 0, [1, 2, 3, 4]));
device.pushErrorScope("validation");
factors.destroy();
device.queue.writeBuffer(factors, 0, new Uint32Array(1));
say((await device.popErrorScope()) !== null);

// More than the shared memory holds, and a page that does not end where it does.
const many = 300001;
const big = device.createBuffer({ size: many * 4, usage: COPY_SRC | COPY_DST });
const back = device.createBuffer({ size: many * 4, usage: MAP_READ | COPY_DST });
const values = new Float64Array(many - 1).map((_, i) => i).subarray(0, 1);
const numbers = new Uint32Array(many).map((_, i) => Math.imul(i, 2654435761));
device.queue.writeBuffer(big, 0, numbers);
device.queue.writeBuffer(big, 8, values);
const copy = device.createCommandEncoder();
copy.copyBufferToBuffer(big, back);
device.queue.submit([copy.finish()]);
await back.mapAsync(1);
const result = new Uint32Array(back.getMappedRange());
say(result.filter((value, i) => value !== numbers[i]).length, result.length);

// The queue has what was written before the program reads, without a submit.
const words = (...numbers) => new Uint32Array(numbers);
const plain = device.createBuffer({ size: 16, usage: MAP_READ | COPY_DST });
const read4 = async () => {
  await plain.mapAsync(GPUMapMode.READ);
  const text = [...new Uint32Array(plain.getMappedRange())].join();
  plain.unmap();
  return text;
};
device.queue.writeBuffer(plain, 0, words(1, 2, 3, 4));
say(await read4());

// Mistakes that a device reports, and that do not end the program.
const reported = async (what, run) => {
  device.pushErrorScope("validation");
  run();
  say(what, (await device.popErrorScope()) instanceof GPUValidationError);
};
const recorded = (buffer) => {
  const commands = device.createCommandEncoder();
  commands.clearBuffer(buffer);
  return commands.finish();
};
const once = recorded(plain);
await reported("first submit", () => device.queue.submit([once]));
await reported("second submit", () => device.queue.submit([once]));
await reported("destroyed", () => {
  const gone = device.createBuffer({ size: 16, usage: COPY_DST });
  const commands = recorded(gone);
  gone.destroy();
  device.queue.submit([commands]);
});
await reported("still mapped", () => {
  const mapped = device.createBuffer({ size: 16, usage: COPY_DST, mappedAtCreation: true });
  device.queue.submit([recorded(mapped)]);
});
await reported("bad commands", () => {
  device.queue.submit([recorded(device.createBuffer({ size: 16, usage: STORAGE }))]);
});
await reported("bad shader", () => {
  const broken = device.createShaderModule({ code: "nonsense" });
  const commands = device.createCommandEncoder();
  const bad = commands.beginComputePass();
  bad.setPipeline(device.createComputePipeline({ layout: "auto", compute: { module: broken } }));
  bad.dispatchWorkgroups(1);
  bad.end();
  device.queue.submit([commands.finish()]);
});
await reported("after the end", () => {
  const commands = device.createCommandEncoder();
  const ended = commands.beginComputePass();
  ended.end();
  ended.end();
});
await reported("finished twice", () => {
  const commands = device.createCommandEncoder();
  commands.finish();
  commands.finish();
});
await reported("bad buffer", () => {
  const bad = device.createBuffer({ size: 16, usage: MAP_READ | STORAGE, mappedAtCreation: true });
  say(new Uint32Array(bad.getMappedRange()).join());
  bad.unmap();
});
await caught("wrong pipeline", () => device.createCommandEncoder().beginComputePass().setPipeline(plain));
await caught("wrong layout", () => device.createPipelineLayout({ bindGroupLayouts: [plain] }));

// Code of the program that runs while an operation takes its operands.
const offset = {
  valueOf() {
    device.queue.writeBuffer(plain, 0, words(7));
    return 8;
  },
};
device.queue.writeBuffer(plain, offset, words(9));
say(await read4());

// Dynamic offsets of any iterable, and `preventDefault`.
const offsets = device.createCommandEncoder();
const last = offsets.beginComputePass();
last.setPipeline(scale);
last.setBindGroup(0, group);
const fresh = { buffer: device.createBuffer({ size: 512, usage: UNIFORM }), size: 16 };
const other = device.createBindGroup({ layout: dynamic, entries: [{ binding: 0, resource: fresh }] });
last.setBindGroup(1, other, new Set([256]));
last.dispatchWorkgroups(1);
last.end();
await reported("offsets", () => device.queue.submit([offsets.finish()]));
device.onuncapturederror = (event) => say("prevented", event.preventDefault());
device.createShaderModule({ code: "nonsense" });
await null;
device.queue.writeBuffer(plain, 0, new SharedArrayBuffer(16));
say(await read4());
const lost = device.lost.then(({ reason }) => say("lost", reason));
device.destroy();
await lost;
device.createShaderModule({ code: "nonsense" });
device.queue.submit([device.createCommandEncoder().finish()]);
await caught("map after the end", () => plain.mapAsync(GPUMapMode.READ));
