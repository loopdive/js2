// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { parentPort, workerData } from "node:worker_threads";
import { tsImport } from "tsx/esm/api";

// Node workers do not consistently inherit the parent's TypeScript loader.
const { PYTHON_IMPORTS, runPythonInstance } = await tsImport("../../../src/runtime/python-run.ts", import.meta.url);

const { module, memory, failure, id, argument, address, name } = workerData;

// A WASI spawn returns its ID synchronously. Each request gets its own reply word outside the guest heap.
function spawn(argument) {
  const reply = new Int32Array(new SharedArrayBuffer(4));
  parentPort.postMessage({ argument, reply });
  Atomics.wait(reply, 0, 0);
  return Atomics.load(reply, 0);
}

const imports = memory ? { env: { ...PYTHON_IMPORTS.env, memory }, wasi: { "thread-spawn": spawn } } : PYTHON_IMPORTS;
const instantiate = () => new WebAssembly.Instance(module, imports);
if (id !== undefined) {
  try {
    instantiate().exports.wasi_thread_start(id, argument);
  } catch (error) {
    Atomics.store(failure, 0, 1);
    throw error;
  }
} else {
  const instance = instantiate();
  new Uint8Array(instance.exports.memory.buffer, address, name.length).set(Buffer.from(name));
  const { output, error, errorOutput } = await runPythonInstance(instance);
  if (error) throw new Error(errorOutput || error);
  parentPort.postMessage(output);
}
