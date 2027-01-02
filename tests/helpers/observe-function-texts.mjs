// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Run a generated synchronous driver in a fresh Node process. Observing the
// constructor must not affect the native oracle or populate its module caches.
import { pathToFileURL } from "node:url";

/** Records the texts of every later `Function(...)` call in `candidates`, until `restore()`. */
function startObserving() {
  const candidates = [];
  const original = globalThis.Function;
  function record(parts) {
    if (parts.length && parts.every((part) => typeof part === "string")) candidates.push(parts);
  }
  globalThis.Function = new Proxy(original, {
    construct(target, parts, receiver) {
      const result = Reflect.construct(target, parts, receiver);
      record(parts);
      return result;
    },
    apply(target, receiver, parts) {
      const result = Reflect.apply(target, receiver, parts);
      record(parts);
      return result;
    },
  });
  const restore = () => {
    globalThis.Function = original;
  };
  return { candidates, restore };
}

export function observeFunctionTexts(run) {
  const { candidates, restore } = startObserving();
  try {
    run();
    return candidates;
  } finally {
    restore();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [entry, name, ...args] = process.argv.slice(2);
  // The driver prepares its package when it is loaded.
  const { candidates } = startObserving();
  const driver = await import(pathToFileURL(entry).href);
  driver[name](...args.map(Number));
  process.stdout.write(JSON.stringify(candidates));
}
