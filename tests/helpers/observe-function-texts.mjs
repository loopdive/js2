// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Run a generated synchronous driver in a fresh Node process. Observing the
// constructor must not affect the native oracle or populate its module caches.
import { pathToFileURL } from "node:url";

export function observeFunctionTexts(run) {
  const candidates = [];
  const original = globalThis.Function;
  function record(parts) {
    if (parts.length && parts.every((part) => typeof part === "string")) candidates.push(parts);
  }
  try {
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
    run();
    return candidates;
  } finally {
    globalThis.Function = original;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [entry, name, ...args] = process.argv.slice(2);
  const driver = await import(pathToFileURL(entry).href);
  const candidates = observeFunctionTexts(() => driver[name](...args.map(Number)));
  process.stdout.write(JSON.stringify(candidates));
}
