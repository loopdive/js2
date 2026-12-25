// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The worker of Node.js in which a compiled CUDA program runs. */
import { WASI } from "node:wasi";
import { parentPort, workerData } from "node:worker_threads";
import { deviceImports } from "./device.mjs";

const { binary, args, signal, limit } = workerData;
const wasi = new WASI({ version: "preview1", args, preopens: { ".": ".", "/": "/" }, returnOnExit: true });
const { instance } = await WebAssembly.instantiate(binary, {
  wasi_snapshot_preview1: wasi.wasiImport,
  webgpu: deviceImports(
    () => instance.exports.memory.buffer,
    (message) => parentPort.postMessage(message),
    signal,
    limit,
  ),
});
parentPort.postMessage({ status: wasi.start(instance) });
