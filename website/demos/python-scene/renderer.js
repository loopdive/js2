// Draws many balls or boxes with WebGPU, with shadows, and light around what shines.
import { product, viewFrom } from "./camera.js";
import { PICTURE, SHADOWS, THINGS } from "./shaders.js";

const HDR = "rgba16float";
const DEPTH = "depth32float";
const SAMPLES = 4;
const SHADOW_SIZE = 2048;
/** How far from the middle things have shadows. */
const REACH = 11;
const STRIDE = 32;
const BACKGROUND = { r: 0.004, g: 0.007, b: 0.02, a: 1 };
const GLOW_LEVELS = [4, 8, 16];

const THING = {
  arrayStride: STRIDE,
  stepMode: "instance",
  attributes: [
    { shaderLocation: 0, offset: 0, format: "float32x4" },
    { shaderLocation: 1, offset: 16, format: "float32x4" },
  ],
};

/** What does not change: where the sun stands and what it sees. */
const SUN = viewFrom([9, 16, 6].map((value) => value * 1.5));
const SUN_DEPTH = 60;
const SUN_MATRIX = product([1 / REACH, 0, 0, 0, 0, 1 / REACH, 0, 0, 0, 0, -1 / SUN_DEPTH, 0, 0, 0, 0, 1], SUN.matrix);

export class Renderer {
  static async create(canvas) {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) throw new Error("This browser has no WebGPU here.");
    const device = await adapter.requestDevice();
    // Safari on an iPhone gave a device, but no context (#10567).
    const context = canvas.getContext("webgpu");
    if (context) return new Renderer(context, device);
    device.destroy();
    throw new Error("This browser has no WebGPU for a canvas.");
  }

  constructor(context, device) {
    this.canvas = context.canvas;
    this.device = device;
    this.context = context;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format: this.format, alphaMode: "opaque" });
    this.frame = device.createBuffer({ size: 192, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.shadows = this.#texture([SHADOW_SIZE, SHADOW_SIZE], DEPTH);
    this.smooth = device.createSampler({ magFilter: "linear", minFilter: "linear" });
    this.#makePipelines();
  }

  /** The picture of the first `count` things in `buffer`, as the page's reader fills it. */
  draw({ camera, buffer, count, isBox, isLitFromMiddle }) {
    const { device, canvas } = this;
    this.#fit(canvas.width, canvas.height);
    const matrix = camera.look(canvas.width / canvas.height);
    const { right, up, back } = SUN;
    const numbers = [
      ...matrix,
      ...SUN_MATRIX,
      ...camera.eye,
      isLitFromMiddle ? 1 : 0,
      ...back,
      0,
      ...right,
      0,
      ...up,
      0,
    ];
    device.queue.writeBuffer(this.frame, 0, new Float32Array(numbers));
    if (count * STRIDE > (this.things?.size ?? 0)) this.#makeRoom(count);
    if (count) device.queue.writeBuffer(this.things, 0, buffer, 0, count * STRIDE);

    const commands = device.createCommandEncoder();
    const shape = isBox ? this.box : this.ball;
    const drawThings = (pass, pipeline, group) => {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.setVertexBuffer(0, this.things);
      pass.draw(isBox ? 36 : 6, count);
      pass.end();
    };
    const shadowDepth = {
      view: this.shadows.createView(),
      depthClearValue: 1,
      depthLoadOp: "clear",
      depthStoreOp: "store",
    };
    const shadowPass = commands.beginRenderPass({ colorAttachments: [], depthStencilAttachment: shadowDepth });
    drawThings(shadowPass, shape.shadow, shape.shadowGroup);

    const color = {
      view: this.samples.createView(),
      resolveTarget: this.picture.createView(),
      clearValue: BACKGROUND,
      loadOp: "clear",
      storeOp: "discard",
    };
    const depth = { view: this.depth.createView(), depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "discard" };
    const mainPass = commands.beginRenderPass({ colorAttachments: [color], depthStencilAttachment: depth });
    drawThings(mainPass, shape.main, shape.mainGroup);

    for (const { pipeline, group, target } of this.steps) {
      const view = (target ?? this.context.getCurrentTexture()).createView();
      const pass = commands.beginRenderPass({ colorAttachments: [{ view, loadOp: "clear", storeOp: "store" }] });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.draw(3);
      pass.end();
    }
    device.queue.submit([commands.finish()]);
  }

  #texture(size, format, sampleCount = 1) {
    const usage = GPUTextureUsage.RENDER_ATTACHMENT | (sampleCount === 1 ? GPUTextureUsage.TEXTURE_BINDING : 0);
    return this.device.createTexture({ size, format, sampleCount, usage });
  }

  #makeRoom(count) {
    this.things?.destroy();
    const usage = GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST;
    this.things = this.device.createBuffer({ size: count * STRIDE, usage });
  }

  #group(pipeline, resources) {
    const entries = resources.map((resource, binding) => ({ binding, resource }));
    return this.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries });
  }

  #makePipelines() {
    const { device, frame, shadows } = this;
    const module = (code) => device.createShaderModule({ code });
    const [shadowCode, thingCode, pictureCode] = [SHADOWS, THINGS, PICTURE].map(module);
    const compare = device.createSampler({ compare: "less", magFilter: "linear", minFilter: "linear" });
    const depthStencil = { format: DEPTH, depthWriteEnabled: true, depthCompare: "less" };
    const uniform = { buffer: frame };

    const shape = (name, cullMode) => {
      const vertex = { entryPoint: name, buffers: [THING] };
      const primitive = { cullMode };
      const shadow = device.createRenderPipeline({
        layout: "auto",
        vertex: { module: shadowCode, ...vertex },
        ...(name === "ball" && { fragment: { module: shadowCode, entryPoint: "ballDepth", targets: [] } }),
        primitive,
        depthStencil,
      });
      const main = device.createRenderPipeline({
        layout: "auto",
        vertex: { module: thingCode, ...vertex },
        fragment: { module: thingCode, entryPoint: `${name}Color`, targets: [{ format: HDR }] },
        primitive,
        depthStencil,
        multisample: { count: SAMPLES, alphaToCoverageEnabled: name === "ball" },
      });
      return {
        shadow,
        main,
        shadowGroup: this.#group(shadow, [uniform]),
        mainGroup: this.#group(main, [uniform, shadows.createView(), compare]),
      };
    };
    this.ball = shape("ball", "none");
    this.box = shape("box", "back");

    const step = (entryPoint, format) =>
      device.createRenderPipeline({
        layout: "auto",
        vertex: { module: pictureCode, entryPoint: "whole" },
        fragment: { module: pictureCode, entryPoint, targets: [{ format }] },
      });
    this.shining = step("shining", HDR);
    this.smaller = step("smaller", HDR);
    this.final = step("final_", this.format);
  }

  /** The pictures in between have the size of the canvas. */
  #fit(width, height) {
    if (this.picture?.width === width && this.picture.height === height) return;
    for (const texture of [this.samples, this.depth, this.picture, ...(this.glows ?? [])]) texture?.destroy();
    this.samples = this.#texture([width, height], HDR, SAMPLES);
    this.depth = this.#texture([width, height], DEPTH, SAMPLES);
    this.picture = this.#texture([width, height], HDR);
    this.glows = GLOW_LEVELS.map((level) =>
      this.#texture(
        [width, height].map((size) => Math.max(1, Math.ceil(size / level))),
        HDR,
      ),
    );
    const { smooth, picture, glows } = this;
    this.steps = glows.map((target, index) => {
      const pipeline = index ? this.smaller : this.shining;
      const source = index ? glows[index - 1] : picture;
      return { pipeline, target, group: this.#group(pipeline, [smooth, source.createView()]) };
    });
    const sources = [picture, ...glows].map((texture) => texture.createView());
    this.steps.push({ pipeline: this.final, group: this.#group(this.final, [smooth, ...sources]) });
  }
}
