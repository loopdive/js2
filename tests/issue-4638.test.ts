// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#4638) Elements and descriptors of arrays, and `arguments` that follow the parameters. A script throws where an answer
// is wrong; it is no module, because only in sloppy code do `arguments` follow the parameters.
import { describe, expect, it } from "vitest";
import { compile, wrapCompiledExports } from "../src/index.js";

const OPTS = {
  fileName: "test.js",
  allowJs: true,
  skipSemanticDiagnostics: true,
  target: "standalone",
} as const;

/** Compile a sloppy script and run its top-level code. Throws iff the script does. */
async function runScript(src: string): Promise<void> {
  const r = await compile(src, OPTS);
  expect(r.success, r.errors.map((e) => e.message).join("\n")).toBe(true);
  expect(WebAssembly.validate(r.binary), "module failed WebAssembly.validate").toBe(true);
  const { instance } = await WebAssembly.instantiate(r.binary, {});
  (instance.exports as { __module_init?: () => void }).__module_init?.();
}

/** Compile a module and return its exported `test()` result. */
async function runModule(src: string): Promise<unknown> {
  const r = await compile(src, OPTS);
  expect(r.success, r.errors.map((e) => e.message).join("\n")).toBe(true);
  expect(WebAssembly.validate(r.binary), "module failed WebAssembly.validate").toBe(true);
  const { instance } = await WebAssembly.instantiate(r.binary, {});
  return wrapCompiledExports(r, instance).test!();
}

describe("#4638 crash roots", () => {
  // test262: built-ins/Object/getOwnPropertyDescriptor/15.2.3.3-2-32.js
  it("reads an empty-string key off a module-global var without trapping", async () => {
    await runScript(`
      var obj = { "": 1 };
      if (obj[""] !== 1) { throw new Error("value"); }
      var d = Object.getOwnPropertyDescriptor(obj, "");
      if (!d || d.value !== 1) { throw new Error("descriptor"); }
    `);
  });

  it("answers hasOwnProperty for an empty-string key", async () => {
    await runScript(`
      var obj = { "": 1 };
      if (!obj.hasOwnProperty("")) { throw new Error("presence"); }
    `);
  });

  // test262: built-ins/Object/defineProperty/15.2.3.6-3-123.js
  it("passes a descriptor holding script-top-level `this` without trapping", async () => {
    await runScript(`
      var obj = {};
      var attr = { configurable: this };
      Object.defineProperty(obj, "property", attr);
      if (obj.hasOwnProperty("property") !== true) { throw new Error("not defined"); }
      delete obj.property;
      if (obj.hasOwnProperty("property") !== false) { throw new Error("not deleted"); }
    `);
  });

  it("keeps the global object as a value when a literal carries it", async () => {
    await runScript(`
        var attr = { g: globalThis };
        if (typeof attr.g !== "object") { throw new Error("typeof " + (typeof attr.g)); }
        if (!attr.g) { throw new Error("falsy"); }
      `);
  }, 180_000);

  // test262: built-ins/Object/defineProperty/15.2.3.6-4-117.js,
  //          built-ins/Object/defineProperties/15.2.3.7-6-a-113.js
  it("writes Array.prototype.length without trapping", async () => {
    await runScript(`
      Array.prototype.length = 0;
      if (Array.prototype.length !== 0) { throw new Error("length"); }
    `);
  });

  it("still sets length on a real array receiver", async () => {
    expect(
      await runModule(`
        var a = [1, 2, 3];
        a.length = 1;
        export function test() { return a.length; }
      `),
    ).toBe(1);
  });
});

describe("#4638 §10.4.4.2 mapped-arguments [[DefineOwnProperty]] ordering", () => {
  // Step 6.b.i writes the mapped parameter from `Desc.[[Value]]`; step 6.b.ii
  // only THEN removes the map entry for `[[Writable]]: false`. Recording the
  // severance first made the parameter write get skipped.
  // test262: built-ins/Object/defineProperty/15.2.3.6-4-{292-1,293-2,293-3,294-1,295-1,296-1}.js
  it("writes the mapped formal before severing the map for writable:false", async () => {
    await runScript(`
      (function (a, b, c) {
        Object.defineProperty(arguments, "0", {
          value: 20,
          writable: false,
          enumerable: false,
          configurable: false
        });
        if (a !== 20) { throw new Error("param not written"); }
      }(0, 1, 2));
    `);
  });

  it("records the stated attributes so gOPD reports them", async () => {
    await runScript(`
      (function (a, b, c) {
        Object.defineProperty(arguments, "0", {
          value: 20,
          writable: false,
          enumerable: false,
          configurable: false
        });
        var d = Object.getOwnPropertyDescriptor(arguments, "0");
        if (!d) { throw new Error("no descriptor"); }
        if (d.value !== 20) { throw new Error("value"); }
        if (d.writable !== false) { throw new Error("writable"); }
        if (d.enumerable !== false) { throw new Error("enumerable"); }
        if (d.configurable !== false) { throw new Error("configurable"); }
      }(0, 1, 2));
    `);
  });

  it("lets a value-only redefine update a non-writable but configurable index", async () => {
    await runScript(`
      (function (a, b, c) {
        Object.defineProperty(arguments, "0", { value: 10, writable: false });
        Object.defineProperty(arguments, "0", { value: 20 });
        if (a !== 10) { throw new Error("param must stay 10 after the map was severed"); }
        var d = Object.getOwnPropertyDescriptor(arguments, "0");
        if (!d || d.value !== 20) { throw new Error("descriptor value"); }
      }(0, 1, 2));
    `);
  });

  it("keeps a plain value define flowing into the formal (pre-#4638 behaviour)", async () => {
    await runScript(`
      (function (a) {
        Object.defineProperty(arguments, "0", { value: 5 });
        if (a !== 5) { throw new Error("param"); }
      }(0));
    `);
  });
});

describe("#4638 concat absent-tail", () => {
  // test262: built-ins/Array/prototype/concat/S15.4.4.4_A3_T2.js / _T3.
  it("does not invent a 0 element for a length-extended operand", async () => {
    await runScript(`
      var a = [0];
      a.length = 3;
      var b = a.concat();
      if (b.length !== 3) { throw new Error("length"); }
      if (b[0] !== 0) { throw new Error("b[0]"); }
      if (b[1] !== undefined) { throw new Error("b[1] = " + b[1]); }
      if (b[2] !== undefined) { throw new Error("b[2]"); }
    `);
  });

  it("reports the absent tail as an absent own property", async () => {
    await runScript(`
      var a = [0];
      a.length = 3;
      var b = a.concat();
      if (b.hasOwnProperty("1") !== false) { throw new Error("hasOwnProperty"); }
    `);
  });

  // A concat hole is copied only after HasProperty sees the inherited numeric
  // entry.  The result therefore owns the copied value, unlike the untouched
  // length-extended tail above.
  // test262: built-ins/Array/prototype/concat/S15.4.4.4_A3_T1.js.
  it("copies an inherited numeric index as an own result element", async () => {
    await runScript(`
      var a = [0];
      a.length = 2;
      Array.prototype[1] = 1;
      var b = a.concat();
      if (b[0] !== 0) { throw new Error("b[0]"); }
      if (b[1] !== 1) { throw new Error("b[1]"); }
      if (b.hasOwnProperty("1") !== true) { throw new Error("hasOwnProperty"); }
    `);
  });

  // The same marker must survive more than one spread operand: both source
  // holes count toward the result length while their reads remain undefined.
  // test262: built-ins/Array/prototype/concat/S15.4.4.4_A1_T4.js.
  it("preserves holes across multiple concat operands", async () => {
    await runScript(`
      var x = [, 1];
      var b = x.concat([], [, ]);
      if (b.length !== 3) { throw new Error("length"); }
      if (b[0] !== undefined) { throw new Error("b[0]"); }
      if (b[1] !== 1) { throw new Error("b[1]"); }
      if (b[2] !== undefined) { throw new Error("b[2]"); }
    `);
  });

  it("leaves a dense concat unchanged", async () => {
    expect(
      await runModule(`
        var a = [1, 2];
        var b = a.concat([3, 4]);
        export function test() { return b.length * 1000 + b[0] * 100 + b[2] * 10 + b[3]; }
      `),
    ).toBe(4 * 1000 + 1 * 100 + 3 * 10 + 4);
  });
});

describe("#4638 measured residuals", () => {
  it("keeps gOPD working for an empty-string key after hasOwnProperty", async () => {
    await runScript(`
      var obj = { "": 1 };
      if (!obj.hasOwnProperty("")) { throw new Error("presence"); }
      var d = Object.getOwnPropertyDescriptor(obj, "");
      if (!d) { throw new Error("descriptor missing after hasOwnProperty"); }
    `);
  });

  // test262: built-ins/Array/isArray/15.4.3.2-1-13.js
  it("answers false for Array.isArray(arguments)", async () => {
    await runScript(`
      var arg;
      (function fun() { arg = arguments; }(1, 2, 3));
      if (Array.isArray(arg) !== false) { throw new Error("isArray"); }
    `);
  });

  // test262: language/arguments-object/10.6-6-2.js
  it("reports arguments.length as configurable", async () => {
    await runScript(`
      (function () {
        var d = Object.getOwnPropertyDescriptor(arguments, "length");
        if (!d || d.configurable !== true) { throw new Error("configurable"); }
      }());
    `);
  });

  // test262: built-ins/Array/prototype/filter/15.4.4.20-5-7.js
  it("passes eval as a filter thisArg", async () => {
    await runScript(`
      function cb(val, idx, obj) { return true; }
      var out = [11].filter(cb, eval);
      if (out[0] !== 11) { throw new Error("out[0]"); }
    `);
  });
});
