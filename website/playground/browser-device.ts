// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9883) The browser's graphics processor for the kernels of Python programs. */
import { webgpuDevice } from "../../src/runtime/webgpu-kernels.js";
import type { GPUDevice } from "../../src/runtime/webgpu-types.js";

let device: Promise<GPUDevice | undefined> | undefined;

/** Undefined in a browser that cannot run such programs on it. */
export function graphicsDevice(): Promise<GPUDevice | undefined> {
  if (!device) {
    const { gpu } = navigator as { readonly gpu?: Parameters<typeof webgpuDevice>[0] };
    device = webgpuDevice(gpu).catch(() => undefined);
    // The next program asks for another one.
    void device.then((found) => found?.lost.then(() => (device = undefined)));
  }
  return device;
}
