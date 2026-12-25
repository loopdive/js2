// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8599) Threads of Node for the loops of a module that `src/runtime/platform/shared-loops.ts` hands to the host. Every
 * thread has its own instance; all of them work on one memory. A thread takes some passes at a time until none is left,
 * so that one with less to do, or that woke late, takes fewer.
 */
import { isMainThread, Worker, workerData } from "node:worker_threads";

/** The words that the threads agree by. */
const [LAUNCHES, OPEN, ACTIVE, NEXT, PASSES, LOOP, ARGUMENTS, READY, FAILED] = Array.from({ length: 9 }, (_, i) => i);
const WORDS = 16;
const MOST_ARGUMENTS = 64;
/** How often a helper looks for work before it sleeps: some ten microseconds, as long as waking it takes. */
const LOOKS = 20_000;
/** How many portions there are for each thread. */
const PORTIONS = 4;

class Shared {
  constructor(buffer) {
    this.words = new Int32Array(buffer, 0, WORDS);
    this.values = new Float64Array(buffer, WORDS * 4, MOST_ARGUMENTS);
  }

  /** Runs passes of the open loop until all are taken. */
  work(run, threads) {
    const { words } = this;
    const passes = words[PASSES];
    const portion = Math.max(1, Math.floor(passes / (threads * PORTIONS)));
    const values = this.values.slice(0, words[ARGUMENTS]);
    for (;;) {
      const from = Atomics.add(words, NEXT, portion);
      if (from >= passes) return;
      run(from, Math.min(from + portion, passes), ...values);
    }
  }
}

function help({ module, memory, buffer, names, threads }) {
  const shared = new Shared(buffer);
  const { words } = shared;
  const loops = instantiate(module, memory, {}, () => unavailable).exports;
  Atomics.add(words, READY, 1);
  Atomics.notify(words, READY);
  for (let seen = 0; ; ) {
    for (let looks = 0; Atomics.load(words, LAUNCHES) === seen; )
      if (++looks > LOOKS) Atomics.wait(words, LAUNCHES, seen);
    seen = Atomics.load(words, LAUNCHES);
    // The loop is not described anew before every active thread has left it.
    Atomics.add(words, ACTIVE, 1);
    try {
      if (Atomics.load(words, OPEN)) shared.work(loops[names[words[LOOP]]], threads);
    } catch {
      Atomics.store(words, FAILED, 1);
    }
    Atomics.sub(words, ACTIVE, 1);
  }
}

function unavailable() {
  throw new Error("a shared loop calls nothing of the host");
}

/** `launchOf` answers the function for the import of a loop's name. */
function instantiate(module, memory, imports, launchOf) {
  const given = { ...imports };
  for (const { module: from, name, kind } of WebAssembly.Module.imports(module)) {
    if (from === "loops") (given.loops ??= {})[name] = kind === "memory" ? memory : launchOf(name);
    else if (!imports[from]) (given[from] ??= {})[name] = unavailable;
  }
  return new WebAssembly.Instance(module, given);
}

/** An instance of `binary` whose loops run on `threads` threads, and what ends them. The program has not started yet. */
export async function startLoopThreads(binary, imports, threads) {
  const module = new WebAssembly.Module(binary);
  const needed = WebAssembly.Module.imports(module).filter(({ module: from }) => from === "loops");
  if (!needed.length) return { instance: new WebAssembly.Instance(module, imports), stop: async () => {} };
  const [, initial, maximum] = needed
    .find(({ kind }) => kind === "memory")
    .name.split(" ")
    .map(Number);
  const memory = new WebAssembly.Memory({ initial, maximum, shared: true });
  const names = needed.flatMap(({ name, kind }) => (kind === "function" ? [name] : []));
  const buffer = new SharedArrayBuffer(WORDS * 4 + MOST_ARGUMENTS * 8);
  const shared = new Shared(buffer);
  const { words, values } = shared;
  const helpers = Array.from(
    { length: threads - 1 },
    () => new Worker(new URL(import.meta.url), { workerData: { module, memory, buffer, names, threads } }),
  );
  helpers.forEach((helper) => helper.unref());
  while (Atomics.load(words, READY) < helpers.length) await new Promise((resolve) => setTimeout(resolve, 1));
  let run;
  const launchOf = (name) => {
    const index = names.indexOf(name);
    return (passes, ...given) => {
      words[LOOP] = index;
      words[PASSES] = passes;
      words[ARGUMENTS] = given.length;
      values.set(given);
      Atomics.store(words, NEXT, 0);
      Atomics.store(words, OPEN, 1);
      Atomics.add(words, LAUNCHES, 1);
      Atomics.notify(words, LAUNCHES);
      shared.work(run[name], threads);
      Atomics.store(words, OPEN, 0);
      while (Atomics.load(words, ACTIVE));
      if (Atomics.load(words, FAILED)) throw new WebAssembly.RuntimeError("a pass of a shared loop failed");
    };
  };
  const instance = instantiate(module, memory, imports, launchOf);
  run = instance.exports;
  return { instance, stop: () => Promise.all(helpers.map((helper) => helper.terminate())) };
}

if (!isMainThread && workerData?.names) help(workerData);
