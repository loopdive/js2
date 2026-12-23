// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as binaryEmitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "../src/emit/resolve-layout.js";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";
import type { Instr } from "../src/wasm/model/instructions.js";
import {
  compile,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
} from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";

async function run(source: string) {
  const expected = runInNewContext(`${source}\nout;`);
  const result = await compile(`${source}\nif (out !== ${JSON.stringify(expected)}) throw 1;`, {
    backend: "wasmgc",
    target: "standalone",
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    fileName: "test.js",
    allowJs: true,
    scriptGoal: true,
    emitWat: true,
    sourceMap: false,
    optimize: false,
    skipSemanticDiagnostics: true,
    deferTopLevelInit: true,
  });
  expect(result.errors.map((error) => error.message)).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  expect(requiredPreparedAbortBodies(result)).toEqual([]);
  expect(WebAssembly.Module.imports(new WebAssembly.Module(result.binary))).toEqual([]);
  const initialize = instantiatePreparedArtifact(result).instance.exports.__module_init as () => void;
  expect(() => initialize()).not.toThrow();
  return result.wat!.split(/^ {2}\(func /m).slice(1);
}

it("uses one cold base helper for multiple keys and preserves the receiver and per-key errors", async () => {
  const functions = await run(`
    function readLeft(value) { return value.left; }
    function readRight(value) { return value.right; }
    function addLeft(value) { value.left += 1; return value.left++; }
    function readLength(value) { return value.length; }
    function readIndex(value) { return value[0]; }
    var input = {left:4,right:8,0:'first'};
    Object.defineProperty(Number.prototype, 'left', {
      configurable:true, get:function() { 'use strict'; return typeof this === 'number' ? this : -10; }
    });
    Object.defineProperty(String.prototype, 'right', {
      configurable:true, get:function() { 'use strict'; return typeof this === 'string' ? this : 'bad'; }
    });
    Object.defineProperty(Boolean.prototype, 'right', {
      configurable:true, get:function() { 'use strict'; return typeof this === 'boolean' ? 'real' : 'bad'; }
    });
    var callable = function() {};
    callable.left = 12;
    var out = String(readLeft(input)) + ':' + readRight(input) + ':' + readLeft(9) + ':' + readRight('str') +
      ':' + readRight(true) + ':' + readLeft(callable) + ':' + readLength('str') + ':' + readIndex(input);
    Object.defineProperty(Number.prototype, 'left', { value:'later' });
    out += ':' + readLeft(9);
    out += ':' + addLeft(input) + ':' + input.left;
    try { addLeft(null); } catch (e) { out += ':' + e.name + ':' + e.message; }
    try { readLeft(null); } catch (e) { out += ':' + e.name + ':' + e.message; }
    try { readRight(undefined); } catch (e) { out += ':' + e.name + ':' + e.message; }
  `);
  const functionNamed = (name: string) => functions.find((body) => body.startsWith(`$${name} `))!;
  const helper = functionNamed("__property_read_base");
  expect(helper).toBeDefined();
  expect(functions.filter((body) => body.startsWith("$__property_read_base "))).toHaveLength(1);
  const fused = functionNamed("__get_with_property_read_base");
  expect(fused).toBeDefined();
  const normalize = new RegExp(`call ${functions.indexOf(helper)}\\s*$`, "m");
  const fusedCall = new RegExp(`call ${functions.indexOf(fused)}\\s*$`, "m");
  // (#8853) The helper gets the receiver and the key, and makes the message itself.
  expect(fused).toMatch(new RegExp(String.raw`local\.get 0\s+local\.get 1\s+${normalize.source}`, "m"));
  // (#8853) A compound's read too, whose key is in a local: the write uses it again.
  for (const name of ["readLeft", "readRight", "addLeft"]) {
    const body = functionNamed(name);
    expect(body).toMatch(fusedCall);
    expect(body).not.toMatch(normalize);
  }
  for (const name of ["readLength", "readIndex"]) {
    const body = functionNamed(name);
    expect(body).not.toMatch(fusedCall);
    expect(body).not.toMatch(normalize);
  }
});

it("emits no shared helper for a proven ordinary receiver", async () => {
  const functions = await run(`Object.prototype.extra = 17; var out = String(({probe:3}).probe);`);
  expect(functions.some((body) => body.startsWith("$__property_read_base "))).toBe(false);
  expect(functions.some((body) => body.startsWith("$__get_with_property_read_base "))).toBe(false);
});

it("retains the primitive receiver for narrow and wide BigInt prototype getters", async () => {
  const functions = await run(`
    function readExtra(value) { return value.extra; }
    Object.defineProperty(BigInt.prototype, "extra", {
      get: function () { "use strict"; return typeof this === "bigint" ? 9 : -1; }
    });
    Object.prototype.extra = 3;
    var out = readExtra(BigInt("18446744073709551616")) + ":" + readExtra(BigInt("0")) + ":" +
      readExtra({}) + ":" + readExtra(true);
  `);
  expect(functions.some((body) => body.startsWith("$__property_read_base "))).toBe(true);
});

it("groups ordinary data operations without moving effects or losing strict write order", async () => {
  const functions = await run(`
    'use strict';
    function copy(receiver) { receiver.destination = receiver.origin; }
    function replace(receiver, a, b) {
      var previous = receiver.type;
      receiver.type = a;
      receiver.value = b;
      return previous;
    }
    function replaceWithEffect(receiver, effect, b) {
      var previous = receiver.type;
      receiver.type = effect();
      receiver.value = b;
      return previous;
    }
    var o = { origin:3, destination:6, type:7, value:8 };
    copy(o);
    var out = String(o.destination) + ':' + replace(o, 9, 10) + ':' + o.type + ':' + o.value;
    out += ':' + replaceWithEffect(o, function() { out += ':effect'; return 11; }, 12);
    o.type = null;
    out += ':' + replace(o, 11, 12) + ':' + o.type + ':' + o.value;
    Object.defineProperty(o, 'value', { writable:false });
    try { replace(o, 13, 14); } catch (e) { out += ':' + e.name + ':' + o.type + ':' + o.value; }
    Object.defineProperty(o, 'origin', { get:function () { this.destination = 20; return 21; } });
    copy(o);
    out += ':' + o.destination;
    try { copy(null); } catch (e) { out += ':' + e.name; }
  `);
  const native = (name: string) => {
    const index = functions.findIndex((body) => body.split("\n", 1)[0]!.includes(`source-objects:js.object.${name}`));
    expect(index).toBeGreaterThanOrEqual(0);
    return new RegExp(`call ${index}\\s*$`, "m");
  };
  const named = (name: string) => functions.find((body) => body.startsWith(`$${name} `))!;
  expect(named("copy")).toMatch(native("try-copy-own-data"));
  expect(named("replace")).toMatch(native("try-replace-data-pair"));
  expect(named("replaceWithEffect")).not.toMatch(native("try-replace-data-pair"));
});

it("copies four ordinary fields in order and preserves effects on a miss", async () => {
  const functions = await run(`
    'use strict';
    function copyFour(receiver) {
      receiver.middle = receiver.initial;
      receiver.end = receiver.middle;
      receiver.last = receiver.delta;
      receiver.other = receiver.final;
    }
    function copyWithEffect(receiver, effect) {
      receiver.middle = receiver.initial;
      receiver.end = receiver.middle;
      effect();
      receiver.last = receiver.delta;
      receiver.other = receiver.final;
    }
    var o = { initial: 7, middle: 2, end: 3, delta: null, last: 4, final: undefined, other: 6 };
    copyFour(o);
    var out = String(o.middle) + ':' + o.end + ':' + o.last + ':' + o.other;
    Object.defineProperty(o, 'delta', {
      get: function () { out += ':get=' + this.end; this.final = 13; return 12; }
    });
    o.initial = 9;
    copyFour(o);
    out += ':' + o.last + ':' + o.other;
    Object.defineProperty(o, 'end', { writable: false });
    o.initial = 11;
    try { copyFour(o); } catch (e) { out += ':' + e.name + ':' + o.middle + ':' + o.end; }
    var p = { initial: 3, middle: 2, end: 4, delta: 5, last: 6, final: 7, other: 8 };
    copyWithEffect(p, function () { p.delta = 14; });
    out += ':' + p.last;
  `);
  const helper = functions.findIndex((body) =>
    body.split("\n", 1)[0]!.includes("source-objects:js.object.try-copy-four-own-data"),
  );
  expect(helper).toBeGreaterThanOrEqual(0);
  const call = new RegExp(`call ${helper}\\s*$`, "m");
  expect(functions.find((body) => body.startsWith("$copyFour "))).toMatch(call);
  expect(functions.find((body) => body.startsWith("$copyWithEffect "))).not.toMatch(call);
});

it("recovers from a slot hint left on a tombstone for a reinserted key", async () => {
  const emission = vi.spyOn(binaryEmitter, "emitBinary");
  try {
    await run(`
      'use strict';
      function copyAfterReinsertion(receiver) {
        receiver.b = receiver.A;
        receiver.c = receiver.b;
        receiver.d = receiver.c;
        receiver.e = receiver.d;
      }
      var o = { a: 1, A: 2, b: 3, c: 4, d: 5, e: 6 };
      var warm = o.A;
      delete o.a;
      delete o.A;
      o.A = 7;
      copyAfterReinsertion(o);
      var out = String(warm) + ':' + o.b + ':' + o.c + ':' + o.d + ':' + o.e;
    `);
    const captured = emission.mock.calls.at(-1)?.[0];
    if (!captured) throw new Error("Missing Wasm emission");
    const diagnostic = structuredClone(captured);
    const copy = diagnostic.functions.find((fn) => fn.name === "copyAfterReinsertion");
    const single = diagnostic.functions.findIndex((fn) => fn.name?.endsWith("js.object.try-copy-own-data"));
    expect(single).toBeGreaterThanOrEqual(0);
    if (!copy) throw new Error("Missing test function");
    const fallbacks: Instr[][] = [];
    walkInstructions(copy.body, (instr) => {
      if (instr.op !== "if") return;
      let copies = 0;
      walkInstructions(instr.then, (arm) => {
        if (arm.op === "call" && absoluteFuncIndex(diagnostic, arm.funcIdx) === single) copies++;
      });
      if (copies === 4) fallbacks.push(instr.then);
    });
    expect(fallbacks).toHaveLength(1);
    // The original artifact has passed. A trap in the diagnostic makes a missed batch observable.
    fallbacks[0]!.splice(0, fallbacks[0]!.length, { op: "unreachable" });
    const inspected = new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(diagnostic)));
    expect(WebAssembly.Module.imports(inspected)).toEqual([]);
    const initialize = new WebAssembly.Instance(inspected).exports.__module_init as () => void;
    expect(() => initialize()).not.toThrow();
  } finally {
    emission.mockRestore();
  }
});

it("passes a property value to arithmetic once across number and conversion cases", async () => {
  const functions = await run(`
    function numeric(value) { return +value.field; }
    var order = "";
    var target = { field: 4 };
    var out = String(numeric(target));
    target.field = -0;
    out += ":" + (1 / numeric(target));
    target.field = -1.25;
    out += ":" + numeric(target);
    Object.defineProperty(target, "field", {get: function() {
      order += "g";
      return {
        valueOf: function() { order += "v"; return this; },
        toString: function() { order += "s"; return "17"; }
      };
    }});
    out += ":" + numeric(target) + ":" + order;
  `);
  const numeric = functions.find((body) => body.startsWith("$numeric "));
  expect(numeric).toBeDefined();
  expect(numeric).toContain("i31.get_s");
});
