// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { parentPort, workerData } from "node:worker_threads";
import { PYTHON_IMPORTS, runPythonInstance } from "../../../src/runtime/python-run.ts";

const { module, address, name } = workerData;
const instance = new WebAssembly.Instance(module, PYTHON_IMPORTS);
new Uint8Array(instance.exports.memory.buffer, address, name.length).set(Buffer.from(name));
const { output, error, errorOutput } = await runPythonInstance(instance);
if (error) throw new Error(errorOutput || error);
parentPort.postMessage(output);
