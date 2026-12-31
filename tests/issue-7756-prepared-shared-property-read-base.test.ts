// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { literalCallPrefix } from "../src/backend/wasmgc/program/source-closure-call-proof.js";
import { localGet, localSet, localTee } from "../src/runtime/wasmgc/values/emit-idioms.js";
import * as binaryEmitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import { BUILTIN_IDENTITY_ONLY_FLAG } from "../src/runtime/wasmgc/values/builtin-function-layouts.js";
import { REALM_BRAND } from "../src/runtime/contracts/native-realm-catalog.js";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";
import type { Instr } from "../src/wasm/model/instructions.js";
import {
  NATIVE_OBJECT_INITIAL_CAPACITY,
  nativeStringLiteralHash,
} from "../src/shared/contracts/ordinary-record-layout.js";
import {
  compile,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
} from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";
import { lastEmitted } from "./helpers/emitted-module.js";

async function runWat(source: string) {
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
  return result.wat!;
}

async function run(source: string) {
  return (await runWat(source)).split(/^ {2}\(func /m).slice(1);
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
    var out = String(o.destination) + ':' + replace(o, 'nine', 10) + ':' + o.type + ':' + o.value;
    out += ':' + replaceWithEffect(o, function() { out += ':effect'; return 11; }, 12);
    o.type = null;
    out += ':' + replace(o, 11, 'twelve') + ':' + o.type + ':' + o.value;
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

function copyStorage(body: string) {
  const view = /\(local \$view \(ref null (\d+)\)\)/.exec(body)?.[1];
  const entry = /\(local \$cell0 \(ref null (\d+)\)\)/.exec(body)?.[1];
  if (!view || !entry) throw new Error("Missing typed copy layout");
  return { view, entry };
}

it.each([
  { receiver: "receiver", parameter: "receiver", argument: "o", direct: 6, searches: 2 },
  { receiver: "this", parameter: "", argument: "", direct: 8, searches: 0 },
])(
  "shares one receiver layout for four ordered copies via $receiver",
  async ({ receiver, parameter, argument, direct, searches }) => {
    // Let observe alone select the receiver keys. A copy through this would
    // select final on its slow path and reserve the last missing slot for other.
    const functions = await run(`
    'use strict';
    function C(n) {
      this.initial = n; this.middle = 2; this.end = 3;
      this.delta = null; this.last = 4; this.final = undefined; this.other = 6;
    }
    var proto = C.prototype;
    ${Array.from({ length: 132 }, (_, i) => `proto.f${i} = ${i};`).join("\n")}
    var out = "";
    function note(value) { out += ':' + value; }
    Object.defineProperty(Number.prototype, 'probe', {get: function () { return 19; }});
    Object.defineProperty(String.prototype, 'probe', {get: function () { return 23; }});
    Object.defineProperty(Boolean.prototype, 'probe', {get: function () { return 29; }});
    function observeUnknown(value) { return value.probe; }
    note(observeUnknown(0)); note(observeUnknown("x")); note(observeUnknown(true));
    note(observeUnknown(new String("x")));
    proto.observe = function () {
      note(this.initial); note(this.middle); note(this.end); note(this.delta);
      note(this.last); note(this.initial); note(this.end); note(this.last);
    };
    proto.copy = function (${parameter}) {
      ${receiver}.middle = ${receiver}.initial;
      ${receiver}.end = ${receiver}.middle;
      ${receiver}.last = ${receiver}.delta;
      ${receiver}.other = ${receiver}.final;
    };
    var o = new C(7);
    note(observeUnknown(o)); o.observe();
    o.copy(${argument}); o.copy(${argument});
    out += ':' + o.middle + ':' + o.end + ':' + o.last + ':' + o.other;
    delete o.initial; o.initial = 9;
    Object.defineProperty(o, 'delta', {
      get: function () { out += ':get=' + this.end; this.final = 13; return 12; }
    });
    o.copy(${argument});
    out += ':' + o.last + ':' + o.other;
    Object.defineProperty(o, 'end', { writable:false });
    o.initial = 11;
    try { o.copy(${argument}); } catch (e) { out += ':' + e.name + ':' + o.middle + ':' + o.end; }
  `);
    const specialized = functions.findIndex((body) => body.startsWith("$__copy_bound_four_"));
    const native = functions.findIndex((body) =>
      body.split("\n", 1)[0]!.includes("source-objects:js.object.try-copy-four-own-data"),
    );
    expect(specialized).toBeGreaterThanOrEqual(0);
    expect(native).toBeGreaterThanOrEqual(0);
    const body = functions[specialized]!;
    const { view, entry } = copyStorage(body);
    const value = PROP_ENTRY_FIELD.value;
    const stores = new RegExp(
      `local.get \\d+\\s+local.get \\d+\\s+struct.get ${entry} ${value}\\s+struct.set ${entry} ${value}\\b`,
      "g",
    );
    expect([...body.matchAll(stores)]).toHaveLength(4);
    const slots = new RegExp(`struct.get ${view} \\d+\\s+local.tee`, "g");
    expect([...body.matchAll(slots)]).toHaveLength(direct);
    const findOwn = functions.findIndex((fn) => fn.startsWith("$__ordinary_object_findOwn "));
    expect(findOwn).toBeGreaterThanOrEqual(0);
    expect([...body.matchAll(new RegExp(`call ${findOwn}\\s*$`, "gm"))]).toHaveLength(searches);
    expect(functions[specialized]).toMatch(new RegExp(`call ${native}\\s*$`, "m"));
    expect(functions.some((body) => new RegExp(`call ${specialized}\\s*$`, "m").test(body))).toBe(true);
  },
  90_000,
);

it("reuses all eight checked copy cells and invalidates the proof after descriptor changes", async () => {
  const functions = await run(`
    'use strict';
    function C(n) {
      this.initial = n; this.middle = 2; this.nextEnd = undefined; this.end = 3;
      this.delta = null; this.last = 4; this.final = undefined; this.other = 6;
    }
    var proto = C.prototype;
    ${Array.from({ length: 132 }, (_, i) => `proto.f${i} = ${i};`).join("\n")}
    var out = "";
    function note(value) { out += ':' + value; }
    Object.defineProperty(Number.prototype, 'probe', { get: function () { return 19; } });
    Object.defineProperty(String.prototype, 'probe', { get: function () { return 23; } });
    Object.defineProperty(Boolean.prototype, 'probe', { get: function () { return 29; } });
    function observeUnknown(value) { return value.probe; }
    note(observeUnknown(0)); note(observeUnknown("x")); note(observeUnknown(true));
    note(observeUnknown(new String("x")));
    proto.observe = function () {
      note(this.initial); note(this.middle); note(this.nextEnd); note(this.end);
      note(this.delta); note(this.last); note(this.final); note(this.other);
      note(this.initial); note(this.middle); note(this.nextEnd); note(this.end);
      note(this.delta); note(this.last); note(this.final); note(this.other);
    };
    proto.copy = function (before) {
      if (before) before(this);
      this.middle = this.initial;
      this.end = this.nextEnd;
      this.last = this.delta;
      this.other = this.final;
      note(this.other);
    };
    var o = new C(7);
    note(observeUnknown(o)); o.observe();
    o.copy(); o.copy(); o.observe();
    o.copy(function (alias) { alias.initial = 91; alias.final = 92; });
    o.observe();
    o.copy(function (alias) {
      alias.copy();
      Object.defineProperty(alias, 'delta', {
        configurable: true, get: function () { note(this.middle); this.final = 83; return 41; }
      });
    });
    o.observe();
    var other = { initial: 5, nextEnd: 6, delta: 7, final: 8, copy: proto.copy };
    other.copy(); note(other.middle); note(other.last);
    Object.defineProperty(proto, 'last', {
      configurable: true, set: function (value) { note(value); this.final = 89; }
    });
    o.copy(function (alias) { delete alias.last; });
    delete proto.last;
    o.last = 0;
    o.copy(); o.copy();
    var alias = o;
    Object.defineProperty(alias, 'delta', {
      get: function () { note(this.end); this.final = 87; return 43; },
      configurable: true
    });
    o.initial = 31; o.nextEnd = 37;
    o.copy(); o.observe();
    delete alias.delta;
    o.copy(); o.copy(); o.observe();
    alias.delta = 47;
    o.copy(); o.copy(); o.observe();
    Object.defineProperty(alias, 'end', { writable: false });
    o.initial = 29;
    try { o.copy(); } catch (e) { note(e.name); }
    o.observe();
  `);
  const specialized = functions.find((body) => body.startsWith("$__copy_bound_four_"));
  if (!specialized) throw new Error("Missing bound four-copy helper");
  const { view, entry } = copyStorage(specialized);
  const marker = new RegExp(`ref.null ${entry}\\s+struct.set ${view} (\\d+)`).exec(specialized)?.[1];
  expect(marker).toBeDefined();
  expect(specialized).toMatch(new RegExp(`struct.get ${view} ${marker}\\s+ref.is_null`));
  const loadCell = String.raw`local\.get 2\s+struct\.get ${view} \d+`;
  const streamedStore = new RegExp(
    String.raw`${loadCell}\s+${loadCell}\s+struct\.get ${entry} ${PROP_ENTRY_FIELD.value}\s+struct\.set ${entry} ${PROP_ENTRY_FIELD.value}`,
    "g",
  );
  expect([...specialized.matchAll(streamedStore)]).toHaveLength(4);
  const invoke = new RegExp(`call ${functions.indexOf(specialized)}\\s*$`, "m");
  const caller = functions.find((fn) => invoke.test(fn));
  if (!caller) throw new Error("Missing bound copy call");
  const hit = caller.split(new RegExp(`struct.get ${view} ${marker}\\s+ref.is_null`))[1]?.split("else")[0];
  expect(hit).toBeDefined();
  expect(hit?.match(new RegExp(`struct.set ${entry} ${PROP_ENTRY_FIELD.value}\\b`, "g"))).toHaveLength(4);
  expect(hit).not.toMatch(/call|ref\.test/);
  const invalidator = functions.findIndex((body) => body.startsWith("$__retire_cursor_descriptor_proof "));
  expect(invalidator).toBeGreaterThanOrEqual(0);
  expect(functions[invalidator]).toMatch(new RegExp(`struct.set ${view} ${marker}\\b`));
  expect(functions.some((body) => new RegExp(`call ${invalidator}\\s*$`, "m").test(body))).toBe(true);
}, 90_000);

it("compares a checked object payload at a bound read without replaying either operand", async () => {
  await run(`
    'use strict';
    var out = "", trace = "", x = {}, y = {};
    function C(value) { this.current = value; this.other = 3; }
    var proto = C.prototype;
    ${Array.from({ length: 132 }, (_, i) => `proto.f${i} = ${i};`).join("\n")}
    proto.observe = function () {
      var a = this.current; var b = this.other;
      return this.current === a && this.other === b;
    };
    function mark(value) { trace += value; }
    proto.compare = function (lhs) {
      return (mark("L"), lhs) === (mark("R"), this.current);
    };
    proto.compareDirect = function () { return this.other === this.current; };
    var box = new C(x);
    function check(lhs) {
      box.other = lhs;
      out += ':' + box.compare(lhs) + ':' + trace; trace = "";
      out += ':' + box.compareDirect() + ':' + trace; trace = "";
    }
    box.observe(); check(x); check(x); check(y);
    box.current = null; check(null); check(undefined);
    box.current = undefined; check(undefined); check(null);
    box.current = 0/0; check(0/0);
    box.current = 'long-string'.slice(0, 4); check('lo' + 'ng');
    box.current = 0; check(-0);
    Object.defineProperty(box, 'current', { configurable:true, get:function() { mark("G"); return x; } });
    check(x); check(y);
    delete box.current;
    Object.defineProperty(proto, 'current', { get:function() { mark(this === box ? "P" : "bad"); return y; } });
    check(y);
  `);
}, 90_000);

it("reads live String.prototype methods and preserves the receiver and evaluation order on a miss", async () => {
  const wat = await runWat(`
    'use strict';
    function take(value) { return value.charCodeAt; }
    function invoke(value) { return value.charCodeAt(1); }
    function ordered(value) { return value.charCodeAt(argument()); }
    var out = String(invoke("abc")), trace = "";
    var other = {};
    Object.defineProperty(other, "charCodeAt", {
      value: function (n) { return this === other ? n + 4 : -1; },
    });
    out += ':' + invoke(other) + ':' + typeof take(other);
    Object.defineProperty(String.prototype, "charCodeAt", {
      configurable:true, writable:true, value:function(n) {
        return typeof this === "string" ? n + 20 : -1;
      },
    });
    out += ':' + invoke("abc");
    String.prototype.charCodeAt = null;
    out += ':' + String(take("abc"));
    String.prototype.charCodeAt = undefined;
    out += ':' + String(take("abc"));
    Object.defineProperty(String.prototype, "charCodeAt", {
      configurable:true, get:function() {
        trace += typeof this === "string" ? "G" : "bad";
        return function (n) { trace += typeof this === "string" ? "C" : "bad"; return n + 30; };
      },
    });
    function argument() {
      trace += "A";
      Object.defineProperty(String.prototype, "charCodeAt", { configurable:true, value:function() { return 49; } });
      return 2;
    }
    out += ':' + ordered("abc") + ':' + invoke("abc") + ':' + trace;
    delete String.prototype.charCodeAt;
    Object.defineProperty(Object.prototype, "charCodeAt", {
      configurable:true, get:function() {
        trace += typeof this === "string" ? "P" : "bad";
        return function(n) { return n + 60; };
      },
    });
    out += ':' + invoke("abc") + ':' + trace;
  `);
  // A literal first probes its live entry. An entry miss searches the prototype table
  // before the caller resumes the general Get with the original receiver.
  const cell = "__read_string_method";
  expect(watCallTargets(wat, watFunction(wat, "take"))).toEqual([cell, "__get_with_property_read_base"]);
  const reader = watFunction(wat, cell);
  expect(reader).toMatch(new RegExp(`struct\\.get \\d+ ${PROP_ENTRY_FIELD.value}\\s+return`));
  const probes = watCallTargets(wat, reader);
  expect(probes).toEqual([expect.stringContaining("source-objects:js.object.try-read-string-prototype-data")]);
  const native = watFunction(wat, probes[0]!);
  expect(native).toContain("ref.eq");
  expect(native).toContain("array.get");
});

it("reads live Function.prototype method data only after excluding an own shadow", async () => {
  // The strict function's own prototype key occupies call's home bucket.
  const mask = NATIVE_OBJECT_INITIAL_CAPACITY - 1;
  expect(nativeStringLiteralHash("prototype") & mask).toBe(nativeStringLiteralHash("call") & mask);
  const functions = await run(`
    'use strict';
    function take(value) { return value.call; }
    function invoke(value) { return value.call({tag:10}, 2); }
    function original(n) { return this.tag + n; }
    var out = String(invoke(original)), trace = "";
    Object.defineProperty(original, "call", {
      configurable:true, value:function() { return this === original ? 19 : -1; }
    });
    out += ':' + invoke(original);
    Object.defineProperty(original, "call", {
      configurable:true, get:function() {
        trace += this === original ? "S" : "bad";
        return function() { return this === original ? 20 : -1; };
      },
    });
    out += ':' + invoke(original);
    delete original.call;
    out += ':' + invoke(original);
    var symbol = Symbol("call");
    Object.defineProperty(original, symbol, { configurable:true, value:57 });
    out += ':' + invoke(original) + ':' + original[symbol];
    for (var i = 0; i < 20; i++) {
      Object.defineProperty(original, 'collider' + i, { configurable:true, value:i });
    }
    out += ':' + invoke(original);
    Object.defineProperty(original, "call", {
      configurable:true, get:function() {
        trace += this === original ? "O" : "bad";
        return function() { return this === original ? 21 : -1; };
      },
    });
    out += ':' + invoke(original);
    delete original.call;
    Object.defineProperty(Function.prototype, "call", {
      configurable:true, writable:true,
      value:function(receiver, n) { return this === original ? receiver.tag + n + 21 : -1; },
    });
    out += ':' + invoke(original);
    Function.prototype.call = undefined;
    out += ':' + String(take(original));
    delete Function.prototype.call;
    Object.defineProperty(Object.prototype, "call", {
      configurable:true, get:function() {
        trace += this === original ? "P" : "bad";
        return function(receiver, n) { return this === original ? receiver.tag + n + 32 : -1; };
      },
    });
    out += ':' + invoke(original) + ':' + trace;
  `);
  const native = functions.findIndex((body) =>
    body.split("\n", 1)[0]!.includes("source-objects:js.object.try-read-function-prototype-data"),
  );
  const fallback = functions.findIndex((body) => body.startsWith("$__get_with_property_read_base "));
  expect(native).toBeGreaterThanOrEqual(0);
  expect(fallback).toBeGreaterThanOrEqual(0);
  const read = functions.find((body) => body.startsWith("$take "))!;
  expect(read).toMatch(new RegExp(`call ${native}\\s*$`, "m"));
  expect(read).toMatch(new RegExp(`call ${fallback}\\s*$`, "m"));
  expect(functions[native]).toContain("ref.eq");
  // (#10003) One loop over the function's own keys, then the slot of the parent.
  expect(functions[native]?.match(/^ +array\.get /gm)).toHaveLength(2);
  expect(functions[native]?.match(/\(loop\b/gm)).toHaveLength(1);
  // (#9471) One call makes the function's object where nothing has read it yet. (#9593) The others look at a built-in's.
  const nameOf = (index: string): string => functions[Number(index)]!.split(" ", 1)[0]!;
  const calls = [...functions[native]!.matchAll(/^ +call (\d+)\s*$/gm)].map(([, callee]) => nameOf(callee!));
  expect([...new Set(calls)]).toEqual([
    "$native-realm:builtins:match",
    "$native-realm:builtins:getPrototypeOf",
    "$__function_object",
  ]);
});

it("requires the unique parameter copy before reusing a literal callback key", () => {
  const valid = [localGet(1), localTee(3)];
  expect(literalCallPrefix(valid, 3)).toEqual(valid);
  expect(literalCallPrefix([localGet(0), localTee(3)], 3)).toBeUndefined();
  expect(literalCallPrefix([localGet(0), localSet(1), ...valid], 3)).toBeUndefined();
  expect(literalCallPrefix([...valid, localGet(0), localTee(3)], 3)).toBeUndefined();
  expect(literalCallPrefix([...valid, localGet(1), localTee(3)], 3)).toBeUndefined();
  expect(literalCallPrefix([...valid, localGet(0), localSet(3)], 3)).toBeUndefined();
});

it("reuses only the live source bag's call absence and reads the current parent data", async () => {
  const functions = await run(`
    'use strict';
    function C(n) { this.x = n; this.y = 3; }
    ${Array.from({ length: 132 }, (_, i) => `C.prototype.f${i} = ${i};`).join("\n")}
    C.prototype.read = function() {
      return this.x + ":" + this.y + ":" + this.x + ":" + this.y +
        ":" + this.x + ":" + this.y + ":" + this.x + ":" + this.y;
    };
    var instance = new C(4), out = instance.read(), trace = "";
    Object.defineProperty(Number.prototype, 'probe', { get: function () { return 19; } });
    Object.defineProperty(String.prototype, 'probe', { get: function () { return 23; } });
    Object.defineProperty(Boolean.prototype, 'probe', { get: function () { return 29; } });
    function mixed(value) { return value.probe; }
    out += ':' + mixed(0) + ':' + mixed("x") + ':' + mixed(true) + ':' + mixed(new String("x"));
    out += ':' + mixed(instance) + ':' + instance.read();
    function f(x) { return this.tag + x; }
    var alias = f;
    var receiver = { tag: 10 };
    function invoke(value, argument) { return value.call(receiver, argument()); }
    function other(value) { return value.apply; }
    function argument() { trace += "A"; return 2; }
    var original = Function.prototype.call;
    out += ':' + invoke(f, argument) + ':' + invoke(alias, argument);
    // A different literal on the same bag must not inherit the call proof.
    out += ':' + String(other(f) === Function.prototype.apply);
    Object.defineProperty(alias, "apply", { configurable:true, get:function() {
      trace += this === f ? "T" : "bad";
      return this.call;
    }});
    out += ':' + String(other(f) === original);
    function* generator(x) { yield this.tag + x; }
    out += ':' + invoke(generator, argument).next().value;
    // Materialized string keys can shadow the canonical probe without sharing its identity.
    var callName = "call!";
    Object.defineProperty(alias, callName.slice(0, 4), {
      configurable:true, get:function() {
        trace += this === f ? "G" : "bad";
        delete alias.call;
        trace += String(invoke(alias, argument));
        return function() { trace += this === f ? "C" : "bad"; return 29; };
      },
    });
    out += ':' + invoke(f, argument) + ':' + invoke(alias, argument);
    out += ':' + invoke(f, function() {
      trace += "M";
      Function.prototype.call = function() { return 31; };
      return 3;
    });
    out += ':' + invoke(f, argument);
    Function.prototype.call = original;
    Object.defineProperty(Function.prototype, "call", {
      configurable:true, get:function() {
        trace += this === f ? "P" : "bad";
        return original;
      },
    });
    out += ':' + invoke(alias, argument);
    Object.defineProperty(Function.prototype, "call", { configurable:true, writable:true, value:original });
    out += ':' + invoke(alias, argument) + ':' + invoke(f, argument);
    out += ':' + invoke(f, argument);
    delete Function.prototype.call;
    Object.defineProperty(Object.prototype, "call", {
      configurable:true, get:function() {
        trace += this === f ? "I" : "bad";
        return function() { return this === f ? 41 : -1; };
      },
    });
    out += ':' + invoke(alias, argument) + ':' + trace;
  `);
  const native = functions.find((body) =>
    body.split("\n", 1)[0]!.includes("source-objects:js.object.try-read-function-prototype-data"),
  );
  expect(native).toBeDefined();
  const literal = functions.findIndex((body) => body.startsWith("$__read_literal_function_call "));
  expect(literal).toBeGreaterThanOrEqual(0);
  const uses = (index: number) => new RegExp(`(?:return_)?call ${index}\\s*$`, "m");
  const invoke = functions.find((body) => body.startsWith("$invoke "));
  const other = functions.find((body) => body.startsWith("$other "));
  expect(invoke).toMatch(uses(literal));
  expect(other).not.toMatch(uses(literal));
  expect(other).toMatch(uses(functions.indexOf(native!)));
  expect(functions[literal]).toMatch(uses(functions.indexOf(native!)));
  expect(functions[literal]).toContain(`i32.const ${BUILTIN_IDENTITY_ONLY_FLAG | REALM_BRAND.generatorFunction}`);
  expect(native).toMatch(/\(local \$callParentEntry /);
  expect(native).toMatch(/\(local \$callParentOwner /);
  // The flag follows the slot of the function's text (#8327).
  const marker = /struct\.set \d+ 7/;
  expect(native).toMatch(marker);
  const insert = functions.find((body) => body.startsWith("$__ordinary_object_insert "));
  expect(insert).toMatch(marker);
  const published = [...native!.matchAll(/\bglobal\.set (\d+)\b/g)].map((hit) => hit[1]);
  expect(published).toHaveLength(2);
  const warmParent = native!
    .split(new RegExp(`^ +global.get ${published[1]}\\s*$`, "m"))[1]!
    .split(/^ +return\s*$/m)[0]!;
  expect(warmParent).toMatch(/^ +local.get \d+\s*\n +local.get \d+\s*\n +ref.eq\s*$/m);
  expect(warmParent).not.toMatch(/^ +ref\.(test|cast)/m);
  expect(native).toMatch(
    new RegExp(
      `struct\\.get \\d+ ${OBJECT_FIELD.flags}\\s*\n +i32.const ${REALM_BRAND.generatorFunction}\\s*\n +i32.and\\s*\n +br_if 0`,
    ),
  );
  const retire = functions.find((body) => body.startsWith("$__retire_layout "));
  for (const index of published) expect(retire).toMatch(new RegExp(`global\\.set ${index}\\b`));
}, 90_000);

it("skips a fresh literal RegExp only after resolving replace and proving no match", async () => {
  const functions = await run(`
    'use strict';
    function clean(s) { return s.replace(/_/g, ""); }
    function unicode(s) { return s.replace(/é/g, ""); }
    function wildcard(s) { return s.replace(/./g, ""); }
    function nonliteral(s, re, replacement) { return s.replace(re, replacement); }
    var out = clean("ab") + ":" + clean("a__b") + ":" + clean("") + ":" + clean("🦦");
    out += ":" + unicode("aéé") + ":" + unicode("🦦") + ":" + wildcard("abc");
    var shared = /_/g;
    shared.lastIndex = 5;
    out += ":" + nonliteral("a", shared, "") + ":" + shared.lastIndex;
    var builtin = String.prototype.replace, retained, trace = "";
    Object.defineProperty(String.prototype, "replace", {
      configurable:true, get:function() {
        trace += typeof this === "string" ? "G" : "bad";
        Object.defineProperty(String.prototype, "replace", {
          configurable:true, value:function(re, replacement) {
            trace += typeof this === "string" && replacement === "" ? "C" : "bad";
            var fresh = re !== retained && re.lastIndex === 0;
            re.lastIndex = 9;
            retained = re;
            return fresh ? "fresh" : "bad";
          },
        });
        return builtin;
      },
    });
    out += ":" + clean("still") + ":" + clean("still") + ":" + clean("still") + ":" + trace;
  `);
  const native = functions.findIndex((body) =>
    body.split("\n", 1)[0]!.includes("source-objects:js.object.can-skip-literal-regexp-replace"),
  );
  expect(native).toBeGreaterThanOrEqual(0);
  const probe = new RegExp(`call ${native}\\s*$`, "m");
  for (const name of ["clean", "unicode"])
    expect(functions.find((body) => body.startsWith(`$${name} `))).toMatch(probe);
  for (const name of ["wildcard", "nonliteral"])
    expect(functions.find((body) => body.startsWith(`$${name} `))).not.toMatch(probe);
  expect(functions[native]).toContain("ref.eq");
});

it("probes only live own computed data and preserves coercions and inherited reads", async () => {
  const wat = await runWat(`
    'use strict';
    function get(o, key) { return o[key]; }
    var trace = "", parent = {};
    var item = Object.create(parent);
    Object.defineProperty(parent, "a", {
      get: function () { trace += this === item ? "P" : "wrong"; return 17; },
    });
    Object.defineProperty(item, "a", { value: undefined, writable: true, configurable: true });
    var out = String(get(item, "a"));
    item.a = null;
    out += ':' + String(get(item, "a"));
    item.a = 11;
    var changingKey = {};
    Object.defineProperty(changingKey, "toString", {
      value: function () { trace += "K"; item.a += 2; return "a"; },
    });
    out += ':' + String(get(item, changingKey));
    Object.defineProperty(item, "a", {
      configurable: true, get: function () { trace += "G"; return 19; },
    });
    out += ':' + String(get(item, "a"));
    delete item.a;
    out += ':' + String(get(item, "a")) + ':' + String(get(item, "missing"));
    Object.defineProperty(item, "a", { value: 23, configurable: true });
    try { get(item, { toString: function () { trace += "T"; throw 5; } }); }
    catch (e) { trace += e; }
    var shadow = Object.create(Array.prototype);
    shadow.map = 29;
    out += ':' + String(get(item, String.fromCharCode(97))) + ':' + String(get(shadow, "map"));
    out += ':' + String(get([13], "0")) + ':' + String(get(new String("s"), "0")) + ':' + trace;
  `);
  // The shared entry may dispatch to versions for guessed and general inputs.
  const entry = "__member_get";
  const calls = (name: string) => watCallTargets(wat, watFunction(wat, name));
  const dispatch = calls(entry);
  const general = entry + "$general";
  const targets = dispatch.includes(general) ? calls(general) : dispatch;
  const position = (name: string) => {
    const index = targets.findIndex((target) => target.endsWith(name));
    expect(index, name).toBeGreaterThanOrEqual(0);
    return index;
  };
  const probe = position("source-objects:js.object.try-read-own-data");
  expect(targets.lastIndexOf(targets[probe]!)).toBe(probe);
  expect(position("source-objects:js.object.get-index")).toBeLessThan(probe);
  expect(position("__to_primitive_object_string")).toBeGreaterThan(probe);
  expect(position("source-objects:js.object.unheld")).toBeGreaterThan(probe);
});

it("converts a computed key once before a proxy reads the current target", async () => {
  await run(`
    function get(o, k) { return o[k]; }
    var out = "", target = { x: 1 };
    var p = new Proxy(target, {
      get: function (o, k, r) { out += r === p ? "trap" : "wrong"; return o[k]; }
    });
    var key = { toString: function () { out += "key"; target.x = 7; return "x"; } };
    var result = get(p, key);
    out += ":" + result;
  `);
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
    const captured = lastEmitted(emission);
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
