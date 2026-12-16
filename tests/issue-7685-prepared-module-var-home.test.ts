// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7685 (a) — an ES module's top-level `var` and function declarations on the Prepared whole-program path get the
// home a script's get (`irOwnedScriptVarHome`, `declarationsReadAsValues`): bindings of the module
// environment, hoisted and `undefined` before their initializer. node runs each body as strict function code, which
// shares those semantics (a `var` is no global-object property, top-level `this` is `undefined`).
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  compileMulti,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
} from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { abortBodies, agreesWithNode, preparedOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const moduleOptions = () => ({ ...preparedOptions(), fileName: "test.mjs" });
// node's answer comes from the body as strict function code, which cannot hold an `export`: none changes a value.
const withoutExports = (body: string) => body.replace(/export \{[^}]*\};?|export (?=function)/g, "");
const strictOut = (body: string): string =>
  String(new Function(`"use strict";\n${withoutExports(body)}\nreturn out;`)());
const agreesAsModule = (body: string) => agreesWithNode(body, true, moduleOptions(), strictOut);

describe("#7685 module top-level var and function bindings on the Prepared path", () => {
  it("reads and writes an object held by a module var", async () => {
    await agreesAsModule(`var o = { x: 1 }; var y = o.x; var a = { x: 1 }; a.x = 2; var out = String(y) + a.x;`);
  });

  it("stores into a module var from a hoisted function, which reads it as undefined before its initializer", async () => {
    await agreesAsModule(`
      var u; function set() { u = 5; } set();
      function read() { return typeof v; } var before = read(); var v = 1;
      var out = String(u) + before + typeof v;`);
  });

  it("keeps one binding for a repeated var", async () => {
    await agreesAsModule(`var x = 1; var x = 2; function f() { return x; } var out = String(f());`);
  });

  it("reads a function declaration as a value with one identity", async () => {
    await agreesAsModule(
      `function g() { return 1; } var h = g; var q = h(); var out = String(q) + (h === g) + typeof g;`,
    );
  });

  it("binds the vars of a top-level for head and its body", async () => {
    await agreesAsModule(`
      var s = 0, last = 0;
      for (var i = 0, list = [1, 2]; i < list.length; i++) { var v = list[i]; s += v; last = v; }
      var out = String(s) + i + list.length + last;`);
  });

  it("binds a for-in head's var and a block's var read before the block runs", async () => {
    await agreesAsModule(`
      var o = { a: 1, b: 2 }; var ks = ""; for (var k in o) { ks += k; }
      function r() { return typeof w; } var b = r(); if (b === "undefined") { var w = "s"; }
      var out = ks + k + b + w;`);
  });

  it("keeps a function declaration that is both exported by name and read as a value", async () => {
    await agreesAsModule(`function g() { return 1; } export { g }; var h = g; var out = String(h === g) + h();`);
  });

  it("reads a scalar var as undefined before its initializer whatever the module exports", async () => {
    await agreesAsModule(`
      function read() { return typeof v; } var before = read(); var v = 1;
      function r() { return b; } var e = r(); var b = true;
      export function k() { return 1; }
      var out = before + e;`);
  });

  it("keeps a scalar var typed when no caller chain of its reader can run before the initializer", async () => {
    const typed = [
      `export function main() { return f(); }\nfunction f() { return x; }\nvar x = 1;`,
      `export function main() { return g(); }\nfunction g() { return f(); }\nfunction f() { return x; }\nvar x = 1;`,
      `var n = 0; function bump() { n = n + 1; } function twice() { bump(); bump(); }
       export function main() { twice(); return n; }`,
      `var x = 1; function f() { return x; } function g() { return f(); } var y = g();
       export function main() { return y; }`,
    ];
    for (const source of typed) expect(await abortBodies(source, moduleOptions())).toEqual([]);
    // `early` runs the chain before `x`'s initializer: `x` is dynamic, and (#8049) the entry's number signature
    // converts it with ToNumber.
    expect(
      await abortBodies(
        `export function main() { return g(); }\nfunction g() { return f(); }\nvar early = g();
         function f() { return x; }\nvar x = 1;`,
        moduleOptions(),
      ),
    ).toEqual([]);
  });

  it("answers the reads proof once per helper, not once per call path", async () => {
    // 4 helpers per layer, 12 layers, each calling every helper of the layer below: 4^12 call paths to `x`'s reader.
    const layer = (depth: number) =>
      [0, 1, 2, 3]
        .map((n) => {
          const callees = depth === 0 ? "x" : [0, 1, 2, 3].map((m) => `h${depth - 1}_${m}()`).join(" + ");
          return `function h${depth}_${n}() { return ${callees}; }`;
        })
        .join("\n");
    const layers = Array.from({ length: 12 }, (_, depth) => layer(depth)).join("\n");
    const source = `var x = 1;\n${layers}\nexport function main() { return h11_0(); }`;
    const started = performance.now();
    expect(await abortBodies(source, moduleOptions())).toEqual([]);
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it("homes a leaf module's nested var and refuses an importing module's", async () => {
    const leaf = `function r() { return typeof w; } var e = r(); if (e !== "undefined") throw 2; else { var w = 5; }
      export function d() { return Number(w); }`;
    const program = (entry: string) =>
      compileMulti({ "entry.ts": entry, "leaf.mjs": leaf }, "entry.ts", { ...preparedOptions(), fileName: undefined });
    const homed = await program(`import { d } from "./leaf.mjs"; if (d() !== 5) throw 1;`);
    expect(homed.errors.map((error) => error.message)).toEqual([]);
    instantiatePreparedArtifact(homed);
    const wrong = await program(`import { d } from "./leaf.mjs"; if (d() !== 6) throw 1;`);
    expect(() => instantiatePreparedArtifact(wrong)).toThrow(WebAssembly.Exception);
    const refused = await program(`import { d } from "./leaf.mjs"; if (d() === 5) { var q = 1; }`);
    expect(refused.errors.map((error) => error.message).join("\n")).toContain(
      "module binding q has no exact typed storage: not-direct",
    );
  });

  it("holds a private array literal: hoisted value, identity, alias writes, same-spelling locals", async () => {
    await agreesAsModule(`
      function kind() { return typeof xs; } var before = kind();
      var xs = [1, 2, 3]; var alias = xs; alias[0] = 9; alias[3] = 4;
      function local() { var xs = [7]; return xs[0]; }
      var out = before + xs[0] + xs.length + (alias === xs) + local();`);
  });

  it("holds a private string literal: reassignment, concatenation, same-spelling locals", async () => {
    await agreesAsModule(`
      var s = "ab"; function local() { var s = "local"; return s; }
      var t = s + "c"; s = s + "d";
      var out = t + s + local();`);
  });

  // (#8049) The export's number signature is the host's: it converts the returned value with ToNumber.
  it("converts a dynamic value returned from an exported function, unannotated as annotated", async () => {
    expect(await abortBodies(`var o = { x: 1 }; export function f() { return o.x; }`, moduleOptions())).toEqual([]);
    expect(
      await abortBodies(`var o = { x: 1 }; export function f(): number { return o.x; }`, {
        ...moduleOptions(),
        fileName: "test.ts",
      }),
    ).toEqual([]);
  });

  // (#7829) It was refused at the export join; it is now presented as a global of the dynamic-value carrier.
  it("presents an exported homed var", async () => {
    await agreesAsModule(`var version = "8.1"; var out = version + "!"; export { version };`);
  });

  // Since #7609 (planTopLevelThis) a module's top-level `this` answers `undefined`; it was refused here before.
  it("reads a module's top-level this as undefined, never the global object", async () => {
    await agreesAsModule(`var t = typeof this; var out = t;`);
  });
});

describe("#7685 internal leaf module var exports", () => {
  const leafConstructor = `var TokenType = function TokenType(label) { this.label = label; };`;
  const program = (entry: string, leaf: string, skipSemanticDiagnostics = false) =>
    compileMulti({ "entry.ts": entry, "leaf.mjs": leaf }, "entry.ts", {
      ...preparedOptions(),
      fileName: undefined,
      skipSemanticDiagnostics,
    });

  it("keeps an aliased import live across constructor replacement in the leaf", async () => {
    const result = await program(
      `import { TokenType as T, replace } from "./leaf.mjs";
       export function probe(): boolean {
         const original = T; const a = new T("old"); replace(); const b = new T("new");
         return original !== T && a.label === "old" && b.label === "updated new";
       }`,
      `${leafConstructor}
       function replace() { TokenType = function TokenType(label) { this.label = "updated " + label; }; }
       export { TokenType, replace };`,
    );
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedEmission(result)).toBeDefined();
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    expect(WebAssembly.Module.imports(new WebAssembly.Module(result.binary))).toEqual([]);
    const probe = instantiatePreparedArtifact(result).instance.exports.probe as () => number;
    expect(probe()).toBe(1);
  });

  // (#8049) The entry's number signature converts the returned function object with ToNumber: NaN.
  it("converts a dynamic internal import returned through a numeric entry signature", async () => {
    const result = await program(
      `import { TokenType } from "./leaf.mjs"; export function probe(): number { return TokenType; }`,
      `${leafConstructor} export { TokenType };`,
      true,
    );
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const probe = instantiatePreparedArtifact(result).instance.exports.probe as () => number;
    expect(probe()).toBeNaN();
  });

  it("keeps dynamic public forwarding outside the internal ABI", async () => {
    const storageRefusal = "module binding TokenType has no exact typed storage: not-direct";
    for (const [entry, refusal] of [
      [`export { TokenType as PublicType } from "./leaf.mjs";`, storageRefusal],
      [`export * from "./leaf.mjs";`, storageRefusal],
      [
        `import * as leaf from "./leaf.mjs"; export { leaf };`,
        "export leaf has no local binding the Prepared path plans",
      ],
    ] as const) {
      const result = await program(entry, `${leafConstructor} export { TokenType };`);
      expect(result.errors.map((error) => error.message)).toContain(refusal);
      expect(requiredPreparedEmission(result)).toBeUndefined();
    }
  });
});
