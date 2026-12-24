// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9089) A computed `import()` in an installed package loads that package's modules, and leaves the rest of the program
// as it is without one.
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";

const LOADER = `export { own } from "./lib/own.mjs"; export const load = (name) => import(name);`;
const FILES = {
  "node_modules/@s/p/index.mjs": LOADER,
  "node_modules/@s/p/lib/own.mjs": `export const own = "own";`,
  "node_modules/q/index.mjs": `export const q = 7;`,
};

/** `run(1)` of a program with a typed entry, whose exports have no value that a namespace object can hold. */
async function runTyped(body: string): Promise<number> {
  const driver = `import { load } from "./node_modules/@s/p/index.mjs"; import { q } from "./node_modules/q/index.mjs";
    let state = q; ${body} export function run(n) { return state + n; }`;
  const { files, entry } = typedEntryProgram(driver, [{ name: "run", arity: 1 }]);
  const build = await compilePreparedBenchmark({ files: { ...files, ...FILES }, entry }, { target: "standalone" });
  if (!build.ok) throw new Error(`${build.stage}: ${build.error}`);
  const { instance } = await WebAssembly.instantiate(build.binary as BufferSource, {});
  const exports = instance.exports as Record<string, Function>;
  exports.__module_init?.();
  return exports.run!(1) as number;
}

describe("#9089 a computed import() in a package", () => {
  it("loads a module of the package, and rejects for a name and a URL of no module", async () => {
    await modulesPrintAsNode({
      ...FILES,
      "entry.mjs": `import { load, own } from "./node_modules/@s/p/index.mjs";
        const report = (name) => load(name).then((ns) => console.log(ns.own === own), () => console.log("rejected"));
        report("./lib/own.mjs").then(() => report("./lib/none.mjs")).then(() => report("file:///none/index.mjs"));`,
    });
  });

  it("loads what an `import()` elsewhere names, and any module for the program's own code", async () => {
    await modulesPrintAsNode({
      ...FILES,
      "node_modules/q/own.mjs": `export const q = 8;`,
      "entry.mjs": `import { load } from "./node_modules/@s/p/index.mjs";
        import "./node_modules/q/own.mjs";
        const own = "q/own";
        import("./node_modules/q/index.mjs")
          .then(() => load("../../q/index.mjs"))
          .then((ns) => console.log(ns.q))
          .then(() => import("./node_modules/" + own + ".mjs"))
          .then((ns) => console.log(ns.q));`,
    });
  });

  it("loads what a computed `import()` elsewhere may load", async () => {
    await modulesPrintAsNode({
      ...FILES,
      "node_modules/q/index.mjs": `export const q = 7; export const own = (name) => import(name);`,
      "entry.mjs": `import { load } from "./node_modules/@s/p/index.mjs"; import { own } from "./node_modules/q/index.mjs";
        own("./index.mjs").then(() => load("../../q/index.mjs")).then((ns) => console.log(ns.q));`,
    });
  });

  it("compiles beside a typed entry", async () => {
    expect(await runTyped("")).toBe(8);
  });

  it("ends the program at the name of another package's module, which it holds and has not prepared", async () => {
    await expect(
      runTyped(`load("../../q/index.mjs").then(() => { state = 0; }, () => { state = 1; });`),
    ).rejects.toThrow(WebAssembly.RuntimeError);
  });
});
