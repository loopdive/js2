// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// WASI Preview 1 threads. The guest owns the pthread record and its Wasm stack. The host supplies
// a fresh instance, the argument from thread-spawn and a positive ID distinct from the main thread.

import { type NativeModule, NativeUnsupportedError } from "../../native/decode-module.js";
import type { NativeEntries } from "../../native/module-to-llvm.js";

const WASI_THREAD_START = "wasi_thread_start";

export const isWasiSpawn = ({ module, name }: NativeModule["imports"][number]): boolean =>
  module === "wasi" && name === "thread-spawn";

function checkSpawn(module: NativeModule, entries: NativeEntries): void {
  if (entries.prefix !== undefined && entries.prefix !== "js2_")
    throw new NativeUnsupportedError("wasi.thread-spawn inside a nested program");
  const entry = module.exports.find(({ kind, name }) => kind === "func" && name === WASI_THREAD_START);
  const type = entry && module.types[module.functionTypes[entry.index]!];
  if (!type || type.params.join() !== "i32,i32" || type.results.length)
    throw new NativeUnsupportedError(
      "wasi.thread-spawn without a wasi_thread_start taking two i32s and returning nothing",
    );
}

export type WasiWorkers = "host" | "guest";

/** A custom C main may start the workers itself. Both ways need one instance per thread. */
export function wasiWorkerEntries(
  module: NativeModule,
  entries: NativeEntries,
): {
  entries: NativeEntries;
  workers?: WasiWorkers;
} {
  const guest = module.imports.some(isWasiSpawn);
  const host = entries.names.includes(WASI_THREAD_START);
  if (!guest && !host) return { entries };
  if (!module.memories.some((memory) => memory.shared)) {
    if (guest) throw new NativeUnsupportedError("wasi.thread-spawn without an imported shared memory");
    return { entries };
  }
  if (module.memories.some((memory) => !memory.shared))
    throw new NativeUnsupportedError("a WASI worker with private memories");
  if (entries.thrown !== undefined)
    throw new NativeUnsupportedError("a WASI worker with an exception variable shared with C");
  if (guest) checkSpawn(module, entries);
  return {
    entries: host ? entries : { ...entries, names: [...entries.names, WASI_THREAD_START] },
    workers: guest ? "guest" : "host",
  };
}

export const WASI_THREADS_C = String.raw`
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>

void js2_initialize(void);
void js2_worker_stack(size_t);
enum { STACK_BYTES = 8 * 1024 * 1024 };
void js2_wasi_thread_start(uint32_t, uint32_t);
typedef struct { uint32_t id, argument; } worker;

static void *run_worker(void *data) {
  worker start = *(worker *)data;
  free(data);
  js2_worker_stack(STACK_BYTES);
  js2_initialize();
  js2_wasi_thread_start(start.id, start.argument);
  return NULL;
}

/* WASI reserves the high three bits. wasi-libc gives the main thread ID 1. */
static uint32_t next_id = 2;
uint32_t js2_wasi_thread_spawn(uint32_t argument) {
  uint32_t id = __atomic_load_n(&next_id, __ATOMIC_RELAXED);
  do {
    if (id >= (1u << 29)) return UINT32_MAX;
  } while (!__atomic_compare_exchange_n(&next_id, &id, id + 1, 0, __ATOMIC_RELAXED, __ATOMIC_RELAXED));

  pthread_attr_t attributes;
  if (pthread_attr_init(&attributes)) return UINT32_MAX;
  worker *start = malloc(sizeof *start);
  pthread_t thread;
  /* The platform default for a secondary thread can be as small as 512 KiB. */
  int failed = !start || pthread_attr_setdetachstate(&attributes, PTHREAD_CREATE_DETACHED)
                      || pthread_attr_setstacksize(&attributes, STACK_BYTES);
  if (!failed) {
    *start = (worker){id, argument};
    failed = pthread_create(&thread, &attributes, run_worker, start);
  }
  pthread_attr_destroy(&attributes);
  if (failed) free(start);
  return failed ? UINT32_MAX : id;
}
`;
