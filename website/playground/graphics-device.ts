// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9883) What the playground does with the graphics processor. */
import type { CompileResult } from "../../src/index.js";
import type { GPUDevice } from "../../src/runtime/webgpu-types.js";
import { graphicsDevice } from "./browser-device.js";
import { usesDevice } from "./standalone-embedder.js";

export const deviceFor = async (result: CompileResult): Promise<GPUDevice | undefined> =>
  usesDevice(result) ? graphicsDevice() : undefined;

/** What the playground says of the run of a Python program. */
export const runNote = (result: CompileResult, milliseconds: number): string =>
  `ran ${milliseconds.toFixed(0)}ms ${usesDevice(result) ? "with WebGPU" : "on the CPU"}`;
