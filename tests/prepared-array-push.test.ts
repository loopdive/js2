// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #7694: Array.prototype.push on the Prepared standalone path, through the array-method table.
import { afterEach, expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions, throwsAsNode } from "./helpers/prepared-node-agreement.js";
import { lastEmitted } from "./helpers/emitted-module.js";

afterEach(() => vi.restoreAllMocks());

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it("pushes onto an array held in a variable, a property and this.x of a prototype method", () =>
  agrees(`
    function P() { this.ctx = [1, 2]; }
    P.prototype.enter = function (v) { return this.ctx.push(v, 9); };
    var p = new P();
    var out = String(p.enter(5)) + ":" + String(p.ctx.length) + ":" + String(p.ctx[2]) + String(p.ctx[3]);
    var o = {};
    o.a = [1, 2, 3];
    var a = o.a;
    out += ":" + String(a.push(4, 5)) + ":" + String(a[4]) + ":" + String(a.push()) + ":" + String(a.length);
    var holes = [1, , 3];
    o.h = holes;
    out += ":" + String(o.h.push(4)) + ":" + String(holes.hasOwnProperty(1)) + ":" + String(holes[3]);
  `));

// Acorn's parseExprList (dist/acorn.mjs), reduced: elements pushed onto a fresh list inside a prototype method, a hole
// as `null`. Acorn declares `var elt = (void 0)`; that initializer, then a store of `null` and a number, traps on main
// apart from push, so the reduction declares `elt` bare.
it("collects a list the way acorn's parseExprList does", () =>
  agrees(`
    function Parser(tokens) { this.tokens = tokens; this.pos = 0; }
    Parser.prototype.eat = function (type) {
      if (this.tokens[this.pos] === type) { this.pos++; return true; }
      return false;
    };
    Parser.prototype.parseExprList = function (close, allowEmpty) {
      var elts = [], first = true;
      while (!this.eat(close)) {
        if (!first) this.eat(",");
        else first = false;
        var elt;
        if (allowEmpty && this.tokens[this.pos] === ",") elt = null;
        else elt = this.tokens[this.pos++];
        elts.push(elt);
      }
      return elts;
    };
    var list = new Parser(["a", ",", ",", "b", "]"]).parseExprList("]", true);
    var out = String(list.length) + ":" + list[0] + ":" + String(list[1]) + ":" + list[2];
  `));

it("pushes onto an array literal in a program that creates no function value", () =>
  agrees(`
    var a = [1, 2, 3];
    var n = a.push(4);
    var out = String(n) + ":" + String(a.length) + ":" + String(a[3]) + ":" + String(a.push(5, 6)) + String(a[5]);
  `));

it("borrows push on array-likes through call and apply, setting each element before length", () =>
  agrees(`
    var push = Array.prototype.push;
    var log = "";
    var r = { length: "1" };
    var out = String(push.call(r, "x", "y")) + ":" + r[1] + r[2] + ":" + String(r.length);
    var s = { length: 2 };
    out += ":" + String(push.apply(s, ["a", "b", "c", "d"])) + ":" + s[2] + s[5] + ":" + String(s.length);
    out += ":" + String([].push.apply([], []));
    var t = {
      get length() { log += "L"; return 1; },
      set length(n) { log += "S" + String(n); },
      set 1(v) { log += "1" + v; },
      set 2(v) { log += "2" + v; }
    };
    var inherits = Object.create({ set 0(v) { log += "0" + v; } });
    inherits.length = 0;
    out += ":" + String(push.call(t, "p", "q")) + String(push.call(inherits, "s")) + ":" + log + String(inherits[0]);
  `));

it("throws the TypeError for String, nullish, oversized and read-only receivers", () =>
  agrees(`
    var push = Array.prototype.push;
    var out = "";
    try { push.call("ab"); } catch (e) { out += String(e instanceof TypeError); }
    try { push.call(new String("")); } catch (e) { out += String(e instanceof TypeError); }
    try { push.call(null, 1); } catch (e) { out += String(e instanceof TypeError); }
    var big = { length: 9007199254740991 };
    try { push.call(big, 1); } catch (e) { out += String(e instanceof TypeError) + String(big.hasOwnProperty("9007199254740991")); }
    var fixed = {};
    Object.defineProperty(fixed, "length", { value: 0 });
    try { push.call(fixed); } catch (e) { out += String(e instanceof TypeError); }
  `));

it("keeps the elements Set before a failing Set or a read-only length", () =>
  agrees(`
    var push = Array.prototype.push;
    var out = "";
    var fixed = {};
    Object.defineProperty(fixed, "length", { value: 0 });
    try { push.call(fixed, "z"); } catch (e) { out += ":" + String(e instanceof TypeError) + fixed[0] + String(fixed.length); }
    var t = { length: 0, set 1(v) { throw new RangeError("no " + v); } };
    try { push.call(t, "a", "b", "c"); } catch (e) { out += ":" + String(e instanceof RangeError) + e.message; }
    out += ":" + t[0] + String(t.length) + String(t.hasOwnProperty("2"));
  `));

it("throws out of an uncaught push without arguments onto a String", () =>
  throwsAsNode(`Array.prototype.push.call("ab");`));

it("keeps the new index when push on a boxed String fails to set its length", () =>
  agrees(`
    var s = new String("ab");
    var before = Object.getOwnPropertyDescriptor(s, "length");
    var out = String(s.length) + ":" + String(before.value) + ":" + String(before.writable);
    out += ":" + String(s[2]) + ":" + String(Object.getOwnPropertyDescriptor(s, "2") === undefined);
    var typeError = false;
    try { [].push.call(s, 1); } catch (e) { typeError = e instanceof TypeError && e.constructor === TypeError; }
    var index = Object.getOwnPropertyDescriptor(s, "2");
    var after = Object.getOwnPropertyDescriptor(s, "length");
    out += ":" + String(typeError) + ":" + String(s[2]) + ":" + String(s.length);
    out += ":" + String(index.value) + ":" + String(index.writable) + ":" + String(index.enumerable);
    out += ":" + String(index.configurable) + ":" + String(after.value) + ":" + String(after.writable);
    `));

it("keeps live lengths across table growth and observes inherited index descriptors", () =>
  agrees(`
    var array = [];
    var result = 0;
    for (var i = 0; i < 40; i++) result = array.push(i);
    array.push(null);
    var out = String(result) + ":" + String(array.length) + ":" + String(array[39]) + ":" + String(array[40]);

    var seen = "";
    var inherited = [];
    Object.defineProperty(Array.prototype, "0", {
      set: function (value) { seen += String(value) + ":" + String(this.length); }, configurable: true
    });
    var length = inherited.push(17);
    delete Array.prototype["0"];
    out += ":" + seen + ":" + String(length) + ":" + String(inherited.hasOwnProperty("0"));

    var blocked = [];
    Object.defineProperty(Object.prototype, "0", {
      value: 19, writable: false, configurable: true
    });
    try { blocked.push(23); } catch (error) { out += ":" + String(error instanceof TypeError); }
    delete Object.prototype["0"];
    out += ":" + String(blocked.length) + ":" + String(blocked.hasOwnProperty("0"));

    var readOnly = [];
    Object.defineProperty(readOnly, "length", { writable: false });
    try { readOnly.push(29); } catch (error) { out += ":" + String(error instanceof TypeError); }
    out += ":" + String(readOnly.length) + ":" + String(readOnly.hasOwnProperty("0"));

    var sparse = [];
    sparse.length = 1073741822;
    out += ":" + String(sparse.push("a")) + ":" + String(sparse.push("b"));
    out += ":" + sparse[1073741822] + sparse[1073741823];
  `));

it("makes an array with its length and stores a pushed element without a property definition", async () => {
  // The errors are told by their constructor: `instanceof` beside `Reflect.ownKeys` waits for #8589.
  const subject = `
    var array = new Array(-0), descriptor = Reflect.getOwnPropertyDescriptor(array, "length");
    var out = String(1 / descriptor.value) + ":" + String(descriptor.writable)
      + String(descriptor.enumerable) + String(descriptor.configurable);
    array.extra = 41;
    out += ":" + Reflect.ownKeys(array).join(",") + ":" + array.push(5) + ":" + array.pop();
    out += ":" + String(Reflect.deleteProperty(array, "length")) + ":" + array.length;
    array.push(7, 11);
    out += ":" + String(delete array[1]) + ":" + array.length;
    Object.defineProperty(array, "length", { writable: false });
    try { array.push(19); } catch (e) { out += ":" + String(e.constructor === TypeError); }
    out += ":" + String(Reflect.getOwnPropertyDescriptor(array, "length").writable);
    Object.defineProperty(Array.prototype, "3", { configurable: true, get: function () { return this.length; } });
    var inherited = new Array(4);
    out += ":" + String(Object.getPrototypeOf(inherited) === Array.prototype) + ":" + inherited[3];
    delete Array.prototype["3"];
    out += ":" + typeof inherited[3];
    var max = new Array(4294967295);
    out += ":" + max.length + ":" + Reflect.ownKeys(max).join(",");
    function invalid(n) {
      try { return String(new Array(n).length); }
      catch (e) { return String(e.constructor === RangeError); }
    }
    out += ":" + invalid(-1) + invalid(1.5) + invalid(4294967296) + invalid(0 / 0);
    var growing = [];
    for (var i = 0; i < 4; i++) growing.push(i);
    out += ":" + growing.push(17) + ":" + growing[4] + ":" + growing.length;
    delete growing[1];
    delete growing[4];
    growing.length = 4;
    out += ":" + growing.push(growing) + ":" + String(growing[4] === growing);
    out += ":" + Reflect.ownKeys(growing).join(",");
    var sealed = Object.seal([5]);
    try { sealed.push(29); } catch (e) { out += ":" + String(e.constructor === TypeError); }
    out += ":" + sealed.length + ":" + sealed[0];
    var aliased = [];
    function emptyArray(again) { return again ? emptyArray() : []; }
    function fourHoles(again) { return again ? fourHoles() : new Array(4); }
    var untouched = emptyArray(), left = emptyArray(true), right = new Array(-0);
    out += ":" + fourHoles().length + ":" + String(Object.getPrototypeOf(left) === Array.prototype);
    left.push(17);
    right[2] = 23;
    out += ":" + String(left !== untouched && left !== right) + ":" + String(left[0]);
    out += ":" + untouched.length + ":" + right.length + ":" + String(right[2]) + ":" + String(0 in right);
    Object.defineProperty(untouched, "length", { writable: false });
    out += ":" + left.push(31) + ":" + untouched.length;
    function lockLength() {
      Object.defineProperty(aliased, "length", { writable: false });
      return 31;
    }
    try { aliased.push(lockLength()); } catch (e) { out += ":" + String(e.constructor === TypeError); }
    out += ":" + aliased.length + ":" + String(aliased.hasOwnProperty("0"));
    // The recursion keeps this a function of its own.
    function pushOnto(target, n, again) { return again ? pushOnto(target, n) : target.push(n); }
    out += ":" + pushOnto(growing, 3);
  `;
  const expected = freshRealmOut(subject);
  const spy = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileAfterRpc(
      `${subject}\nif (out !== ${JSON.stringify(expected)}) throw 1;`,
      runnerOptions(),
    );
    expect(result.errors.map(({ message }) => message)).toEqual([]);
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = lastEmitted(spy)!;
    const callsOf = (name: string) => {
      const calls = new Set<string>();
      walkInstructionDag(mod.functions.find((fn) => fn.name.endsWith(name))!.body, (op) => {
        if (op.op === "call") calls.add(mod.functions[absoluteFuncIndex(mod, op.funcIdx)]!.name);
      });
      return [...calls];
    };
    // Neither a new array's `length` nor a pushed element goes through a define.
    const definesProperty = (name: string) => /^__ordinary_object_(insert|define|data)/.test(name);
    expect(callsOf(":array-create").filter(definesProperty)).toEqual([]);
    const empty = mod.globals.findIndex((g) => g.name === "emptyDenseElements");
    expect(empty).toBeGreaterThanOrEqual(0);
    expect(mod.globals[empty]!.mutable).toBe(false);
    const factory = mod.functions.find((fn) => fn.name.endsWith(":array-create"))!;
    let shared = 0;
    walkInstructionDag(factory.body, (op) => {
      if (op.op === "global.get" && op.index === empty) shared++;
    });
    expect(shared).toBe(1);
    const specialized = mod.functions.find((fn) => fn.name === "__create_empty_array");
    if (!specialized) throw new Error("Missing specialized empty array creation");
    expect(callsOf("emptyArray")).toContain(specialized.name);
    expect(callsOf("fourHoles")).toContain(factory.name);
    expect(callsOf("fourHoles")).not.toContain(specialized.name);
    expect(callsOf(specialized.name)).not.toContain("__box_number");
    const sharedReads: number[] = [];
    let records = 0;
    walkInstructionDag(specialized.body, (op) => {
      if (op.op === "global.get" && op.index === empty) sharedReads.push(op.index);
      if (op.op === "struct.new") records++;
      expect(op.op.startsWith("f64.")).toBe(false);
    });
    expect(sharedReads).toEqual([empty]);
    // The array itself and its writable length descriptor stay fresh.
    expect(records).toBe(2);
    expect(callsOf("js.object.try-array-push-one")).toEqual([
      expect.stringMatching(/:dense:index-free-chain$/),
      expect.stringMatching(/:dense:append$/),
    ]);
    expect(callsOf(":dense:append")).toEqual([]);
    expect(callsOf("pushOnto")).toContain("__read_array_method");
    const wasm = new WebAssembly.Module(Uint8Array.from(result.binary));
    (new WebAssembly.Instance(wasm).exports.__module_init as () => void)();
  } finally {
    spy.mockRestore();
  }
}, 180_000);
