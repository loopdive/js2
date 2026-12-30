// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// One command per fresh process. V8 gets a classic script so an unbound
// call has the same receiver as it does in the original benchmark.
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { WASI } from "node:wasi";

const file = process.argv[2];
const bytes = readFileSync(file);
const start = performance.now();

function prepare() {
  if (file.endsWith(".js")) {
    const script = new Script(bytes.toString("utf8"));
    return { compiled: performance.now(), run: () => script.runInThisContext() };
  }
  const module = new WebAssembly.Module(bytes);
  const compiled = performance.now();
  const wasi = new WASI({ version: "preview1", args: ["program"], returnOnExit: true });
  const instance = new WebAssembly.Instance(module, wasi.getImportObject());
  return {
    compiled,
    run() {
      const code = wasi.start(instance);
      if (code !== 0) throw new Error("WASI exit " + code);
    },
  };
}

const { compiled, run } = prepare();
const ready = performance.now();
run();
console.error(
  JSON.stringify({ compileMs: compiled - start, initMs: ready - compiled, runMs: performance.now() - ready }),
);
