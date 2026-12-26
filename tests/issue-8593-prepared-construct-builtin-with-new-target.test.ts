// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8593 — `Reflect.construct(X, args, newTarget)` of a realm built-in on the Prepared path, against node: the object has
// X's slots and newTarget's `prototype`, which is read at the step X's specification reads it (the log holds each read
// and conversion), or X's own prototype where that is no object.
import { afterEach, describe, expect, it } from "vitest";
import { agreesWithNode, runPrepared, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(yieldToRpc);

const SLOW = 300_000;
const PRELUDE = `
var log = [];
function note(name, make) {
  try { log.push(name + ":" + make()); }
  catch (e) { log.push(name + "!" + e.name + (e.message === "stop" ? " stop" : "")); }
}
function N() {}
var own = N.prototype;
var logs = Object.defineProperty(function () {}.bind(), "prototype", { get: function () { log.push("get"); return own; } });
var stops = Object.defineProperty(function () {}.bind(), "prototype", { get: function () { throw new Error("stop"); } });
function arg(v) {
  return { valueOf: function () { log.push("v" + v); return v; }, toString: function () { log.push("s" + v); return "" + v; } };
}
function kin(o, X) { return [Object.getPrototypeOf(o) === own, Object.getPrototypeOf(o) === X.prototype]; }
`;
const agrees = (body: string) => agreesWithNode(`${PRELUDE}${body}\nvar out = log.join(";");`, true, runnerOptions());

describe("#8593 Reflect.construct of a built-in with another newTarget", { timeout: SLOW }, () => {
  it("buffers and TypedArrays", () =>
    agrees(`
var size = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength").get;
note("ArrayBuffer", function () { var o = Reflect.construct(ArrayBuffer, [arg(5)], logs); return kin(o, ArrayBuffer) + size.call(o); });
note("too long", function () { return Reflect.construct(ArrayBuffer, [7e15], stops); });
note("negative", function () { return Reflect.construct(ArrayBuffer, [-1], stops); });
note("SharedArrayBuffer", function () { return kin(Reflect.construct(SharedArrayBuffer, [arg(2)], logs), SharedArrayBuffer); });
note("DataView", function () {
  var o = Reflect.construct(DataView, [new ArrayBuffer(8), arg(2), arg(4)], logs);
  return kin(o, DataView) + DataView.prototype.getInt8.call(o, 0);
});
note("offset", function () { return Reflect.construct(DataView, [new ArrayBuffer(8), 9], stops); });
note("in range", function () { return Reflect.construct(DataView, [new ArrayBuffer(8), 1], stops); });
note("no buffer", function () { return Reflect.construct(DataView, [{}], stops); });
note("Uint8Array", function () { return kin(Reflect.construct(Uint8Array, [arg(2)], logs), Uint8Array); });
note("bound", function () { return kin(Reflect.construct(ArrayBuffer.bind(null, 3), [], N), ArrayBuffer); });
note("own", function () { return kin(Reflect.construct(DataView, [new ArrayBuffer(1)]), DataView); });`));

  it("the other families", () =>
    agrees(`
own.set = function (k, v) { log.push("set" + k); return Map.prototype.set.call(this, k, v); };
note("Map", function () { var o = Reflect.construct(Map, [[[1, 2]]], logs); return kin(o, Map) + Map.prototype.get.call(o, 1); });
note("Set", function () { return Reflect.construct(Set, [1], stops); });
note("Promise", function () { return kin(Reflect.construct(Promise, [function () { log.push("run"); }], logs), Promise); });
note("not run", function () { return Reflect.construct(Promise, [function () { log.push("run"); }], stops); });
note("no executor", function () { return Reflect.construct(Promise, [], stops); });
note("TypeError", function () { var o = Reflect.construct(TypeError, [arg(4)], logs); return kin(o, TypeError) + o.message; });
note("Array", function () { var o = Reflect.construct(Array, [1, 2], logs); return kin(o, Array) + Array.isArray(o) + o.length; });
note("Array -1", function () { return Reflect.construct(Array, [-1], stops); });
note("Date", function () { var o = Reflect.construct(Date, [2000, arg(1)], logs); return kin(o, Date) + Date.prototype.getMonth.call(o); });
note("String", function () { var o = Reflect.construct(String, [arg(6)], logs); return kin(o, String) + o.length; });
note("Number", function () { return kin(Reflect.construct(Number, [], logs), Number); });
note("Object", function () { var o = Reflect.construct(Object, [{ a: 1 }], N); return kin(o, Object) + o.a; });
note("same", function () { return Reflect.construct(Object, [{ a: 1 }], Object).a; });
note("WeakRef", function () { var t = {}, o = Reflect.construct(WeakRef, [t], logs); return kin(o, WeakRef) + (WeakRef.prototype.deref.call(o) === t); });
note("WeakRef 1", function () { return Reflect.construct(WeakRef, [1], stops); });
note("Registry", function () { return kin(Reflect.construct(FinalizationRegistry, [function () {}], logs), FinalizationRegistry); });
note("Registry 1", function () { return Reflect.construct(FinalizationRegistry, [1], stops); });
class Ref extends WeakRef { get held() { return this.deref(); } }
note("super", function () { return new Ref(own).held === own; });
note("Symbol", function () { return Reflect.construct(Symbol, [], stops); });`));

  it("targets that are values, prototypes that are no object, operands that are no constructor", () =>
    agrees(`
function via(X, args, T) { return Reflect.construct(X, args, T); }
note("named", function () { return [Reflect.construct(ArrayBuffer, [1], N), Reflect.construct(Map, [], N)].length; });
note("buffer", function () { return kin(via(ArrayBuffer, [1], N), ArrayBuffer); });
note("map", function () { return via(Map, [[[1, 2]]], Map).get(1); });
note("typed", function () { return kin(via(Uint8Array, [[1, 2]], N), Uint8Array); });
note("source", function () { return via(function (x) { this.x = x; }, [4], N).x; });
note("target", function () { return via(Math.max, [], N); });
note("newTarget", function () { return via(ArrayBuffer, [], Math.max); });
note("list", function () { return via(ArrayBuffer, 1, N); });
[undefined, null, 1, "x", true].forEach(function (p) {
  function F() {}
  F.prototype = p;
  note(p, function () { return kin(via(ArrayBuffer, [1], F), ArrayBuffer) + "" + kin(via(Map, [], F), Map); });
});
class S extends SharedArrayBuffer { get twice() { return this.byteLength * 2; } }
note("super", function () { return new S(4).twice + "" + (new S(4).slice(1) instanceof S); });
note("subclass", function () { return Reflect.construct(SharedArrayBuffer, [3], S).twice; });`));

  // Node's `SafeStringPrototypeSplit` makes its expressions like this.
  it("a RegExp target that is its own newTarget", () =>
    agrees(`
var bound = function () {}.bind();
var construct = Reflect["con" + "struct"];
note("spelled", function () { return Reflect.construct(RegExp, ["a+", "g"]).exec("caab"); });
note("explicit", function () { return Reflect.construct(RegExp, [/b/i], RegExp).flags; });
note("read", function () { return construct(RegExp, ["a+"]).exec("caab"); });`));

  it("RegExp (#9218)", () =>
    agrees(`
note("RegExp", function () { var o = Reflect.construct(RegExp, ["a", "g"], logs); return kin(o, RegExp) + RegExp.prototype.exec.call(o, "ba").index; });
note("early error", function () { return Reflect.construct(RegExp, ["("], N); });`));

  // V8 reads newTarget's `prototype` before a TypedArray's length, so node is no reference for the first; the second
  // detaches through the Test262 host's entry, which node has not.
  it.each([
    [
      "converts a TypedArray's length before it reads `prototype` (§23.2.5.1)",
      `Reflect.construct(Uint8Array, [-1], stops);`,
      "RangeError",
    ],
    [
      "checks a DataView's buffer again after it reads `prototype` (§25.3.2.1 step 11)",
      `var buffer = new ArrayBuffer(8);
Reflect.construct(DataView, [buffer, 0], Object.defineProperty(function () {}.bind(), "prototype", {
  get: function () { __js2wasm_detach_array_buffer(buffer); return own; }
}));`,
      "TypeError",
    ],
  ])("%s", async (_name, body, error) => {
    const source = `${PRELUDE}
var thrown = "none";
try { ${body} } catch (e) { thrown = e.name; }
if (thrown !== "${error}") throw thrown;`;
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  });
});
