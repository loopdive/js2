// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// One CPython invocation. The supervisor stays outside Wasm so it can start a grandchild, report a trap
// or stop all the workers even while the parent is blocked in pthread_join.
import { Worker } from "node:worker_threads";
import { observeSharedGrowth } from "../../../src/link/shared-growth.ts";
import { interpreterMemory } from "../../../src/link/shared-snapshot.ts";
import { MOST_THREADS } from "../../../src/shared/contracts/thread-host.ts";

const ENTRY = new URL("./wasm-worker.mjs", import.meta.url);

/** Compile once for the suite. Each module starts in its own copy of the interpreter's heap. */
export function wasmProgram(binary) {
  const shared = interpreterMemory(binary);
  if (shared && shared.initial < shared.maximum) {
    // Validate before introducing scratch locals, so an invalid local stays an error.
    if (!WebAssembly.validate(binary)) throw new WebAssembly.CompileError("Invalid shared WASI program");
    binary = observeSharedGrowth(binary);
  }
  const module = new WebAssembly.Module(binary);
  const spawn = WebAssembly.Module.imports(module).some(
    ({ module, name, kind }) => module === "wasi" && name === "thread-spawn" && kind === "function",
  );
  if (spawn && !shared) throw new Error("wasi.thread-spawn requires shared env.memory");
  if (
    spawn &&
    !WebAssembly.Module.exports(module).some(({ name, kind }) => name === "wasi_thread_start" && kind === "function")
  )
    throw new Error("wasi.thread-spawn requires wasi_thread_start");
  return (address, name, timeout) => run(module, shared && new WebAssembly.Memory(shared), { address, name }, timeout);
}

async function run(module, memory, request, timeout) {
  const workers = new Set();
  // Node can deliver the root's output and exit before a child's uncaught error event.
  const failure = memory && new Int32Array(new SharedArrayBuffer(4));
  const trapped = () => failure && Atomics.load(failure, 0);
  // wasi-libc reserves 1 for the main thread and the top three bits of each ID.
  let next = 2;
  let timer;
  let closing = false;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), timeout);

      function launch(data) {
        const worker = new Worker(ENTRY, {
          workerData: { module, memory, failure, ...data },
          // test_ast and test_functools exercise recursion beyond Node's default worker stack.
          resourceLimits: { stackSizeMb: 16 },
        });
        workers.add(worker);
        worker.once("error", reject);
        worker.once("messageerror", reject);
        worker.once("exit", (code) => {
          workers.delete(worker);
          if (code !== 0 || (worker === root && !trapped())) reject(new Error("Wasm worker stopped, exit " + code));
        });
        worker.on("message", (message) => {
          if (closing || trapped()) return;
          if (worker === root && typeof message === "string") return resolve(message);
          try {
            Atomics.store(message.reply, 0, spawn(message.argument));
            Atomics.notify(message.reply, 0);
          } catch (error) {
            reject(error);
          }
        });
        return worker;
      }

      // Resource exhaustion is a failure of pthread_create. A trap in a running worker ends the whole invocation.
      function spawn(argument) {
        if (workers.size >= MOST_THREADS || next >= 1 << 29) return -1;
        try {
          launch({ id: next, argument });
          return next++;
        } catch (error) {
          if (error.code === "ERR_WORKER_INIT_FAILED") return -1;
          throw error;
        }
      }

      const root = launch(request);
    });
  } finally {
    closing = true;
    clearTimeout(timer);
    await Promise.all(Array.from(workers, (worker) => worker.terminate()));
  }
}
