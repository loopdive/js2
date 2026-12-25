// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Runs a compiled CUDA program in Node.js: `node run.mjs <folder> [arguments]`. Needs the package `webgpu`. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { create, globals } from "webgpu";
import { Device } from "./device.mjs";

const [folder, ...args] = process.argv.slice(2);
if (!folder) {
  console.error("usage: node run.mjs <folder with program.wasm and kernels.json> [arguments of the program]");
  process.exit(2);
}
Object.assign(globalThis, globals);
// Dawn does not survive that its first object is collected as garbage.
globalThis.gpu = create([]);
const kernels = JSON.parse(readFileSync(join(folder, "kernels.json"), "utf8"));
const device = await Device.open(globalThis.gpu, kernels);
console.error(
  `GPU: ${device.info.description || device.info.device || device.info.vendor}, ${device.info.architecture}`,
);
const taken = new Map();
if (process.env.WATCH_KERNELS)
  device.watch((name, time, sizes) => {
    if (process.env.WATCH_KERNELS === "all") console.error(name, sizes.join(" "), `${time.toFixed(2)} ms`);
    const [count, sum] = taken.get(name) ?? [0, 0];
    taken.set(name, [count + 1, sum + time]);
  });
const signal = new Int32Array(new SharedArrayBuffer(8));
const worker = new Worker(new URL("./program.mjs", import.meta.url), {
  workerData: {
    binary: readFileSync(join(folder, "program.wasm")),
    args: [folder, ...args],
    signal,
    limit: device.limit,
  },
});
const ended = new Promise((resolve, reject) => {
  worker.on("message", ({ status }) => status !== undefined && resolve(status));
  worker.on("error", reject);
});
try {
  process.exitCode = await Promise.race([ended, device.serve(worker, signal)]);
} catch (error) {
  console.error(String(error));
  process.exitCode = 1;
}
for (const [name, [count, sum]] of [...taken].sort(([, a], [, b]) => b[1] - a[1]))
  console.error(`${sum.toFixed(1).padStart(10)} ms ${String(count).padStart(6)} times ${name}`);
process.exit();
