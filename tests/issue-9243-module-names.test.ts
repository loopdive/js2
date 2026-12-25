// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9243 — on the Prepared path: `Reflect.defineProperty` of a module's export, names a module forwards, and a name that
// one module declares and another reads unbound.
import { describe, expect, it } from "vitest";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { modulesAgreeWithNode } from "./helpers/prepared-module-agreement.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";

const LEAF = `export var v = "s"; export let z = 1; export function f() {}`;
const NAME = `function name(f) { try { return String(f()); } catch (e) { return e.name; } }`;

describe("#9243 names of modules", { timeout: 240_000 }, () => {
  it("answers whether an export takes a descriptor", async () => {
    await modulesAgreeWithNode({
      "leaf.mjs": LEAF,
      "entry.mjs": `import * as ns from "./leaf.mjs"; ${NAME} var out = "";
        var descriptors = [{}, { value: 9 }, { value: "s" }, { value: "s", writable: true, enumerable: true },
          { writable: false }, { writable: true }, { enumerable: false }, { configurable: true },
          { configurable: false }, { get() {} }, { value: undefined }];
        for (var key of ["v", "z", "f", "nope", Symbol.toStringTag])
          for (var d of descriptors) out += name(() => Reflect.defineProperty(ns, key, d)) + ",";
        out += ns.v + ns.z + typeof ns.f;`,
    });
  });

  it("still answers for the other objects of a program with a namespace object", async () => {
    await modulesAgreeWithNode({
      "leaf.mjs": LEAF,
      "entry.mjs": `import * as ns from "./leaf.mjs"; ${NAME} var out = Object.keys(ns).join(); var log = "";
        var fixed = Object.defineProperty({}, "k", { value: 1, writable: true, enumerable: true });
        var sealed = Object.seal({ k: 1 }), frozen = Object.freeze({ k: 1 }), open = { k: 1 }, list = Object.seal([1]);
        var half = Object.defineProperty({}, "k", { get() { log += "g"; return 1; }, set(x) { log += "s"; } });
        function fn() {} Object.defineProperty(fn, "k", { value: 1, writable: true });
        for (var o of [fixed, sealed, frozen, open, half, fn]) {
          out += name(() => Reflect.defineProperty(o, "k", { value: 2 })) + o.k;
          out += name(() => Reflect.defineProperty(o, "k", { value: 3, writable: false })) + o.k;
          out += name(() => Reflect.defineProperty(o, "k", { value: 4 })) + o.k + ",";
        }
        out += name(() => Reflect.defineProperty(list, 0, { value: 5 })) + list[0] + log;`,
    });
  });

  it("throws where the export is not initialized", async () => {
    await modulesAgreeWithNode({
      "entry.mjs": `import * as ns from "./entry.mjs"; ${NAME}
        var out = name(() => Reflect.defineProperty(ns, "l", { value: 1 })) + name(() => Reflect.defineProperty(ns, "l", {}));
        export let l = 4; out += name(() => Reflect.defineProperty(ns, "l", { value: 4 }));`,
    });
  });

  it("reads forwarded variables of every kind through the forwarding module", async () => {
    await modulesAgreeWithNode({
      "leaf.mjs": `export var o = { a: 1 }; export var u; export let s = "t"; export class C {} export default [1];
        export function set() { o = "new"; u = 2; }`,
      "mid.mjs": `export * from "./leaf.mjs"; export { o as again, default } from "./leaf.mjs"; export * as all from "./leaf.mjs";`,
      "entry.mjs": `import list, * as ns from "./mid.mjs"; import { o, u, set, again } from "./mid.mjs";
        var out = o.a + typeof u + again.a + list[0] + Object.keys(ns).join() + Object.keys(ns.all).join();
        set(); out += o + u + again + ns.o + ns.all.u + typeof ns.C + ns.s;
        export { o, u } from "./leaf.mjs"; export * from "./leaf.mjs";`,
    });
  });

  // The eval itself has no code on this path yet: its function aborts when called, and nothing calls it.
  it("keeps the names of a module with a direct eval out of the other modules", async () => {
    const result = await compileMultiAfterRpc(
      {
        "leaf.mjs": `var hidden = 1; let lexical = 2; export function run(text) { return eval(text); }
          export function read() { return hidden + lexical; }`,
        "entry.mjs": `import { read } from "./leaf.mjs"; ${NAME}
          var out = String(read()) + typeof hidden + typeof run + name(() => hidden) + name(() => lexical);
          if (out !== "3undefinedundefinedReferenceErrorReferenceError") throw 1;`,
      },
      "entry.mjs",
      { ...runnerOptions(), fileName: "entry.mjs", scriptGoal: false, moduleGoal: true },
    );
    expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
    const { exports } = instantiatePreparedArtifact(result).instance;
    expect(exports.__module_init as () => void).not.toThrow();
  });
});
