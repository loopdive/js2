// #10567: Safari on an iPhone gave a graphics device but no context for the canvas, and the scene stayed empty.
import { afterEach, expect, it, vi } from "vitest";
import { Renderer } from "../website/demos/python-scene/renderer.js";

afterEach(() => vi.unstubAllGlobals());

it("a canvas without a WebGPU context lets go of the device and is an error that the view can handle", async () => {
  const device = { destroy: vi.fn() };
  vi.stubGlobal("navigator", { gpu: { requestAdapter: async () => ({ requestDevice: async () => device }) } });
  await expect(Renderer.create({ getContext: () => null })).rejects.toThrow("no WebGPU for a canvas");
  expect(device.destroy).toHaveBeenCalledOnce();
});
