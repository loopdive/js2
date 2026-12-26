// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9768 — a write to a constant key sets an ordinary object's property in place and leaves every other receiver to a
// function the program's writes share. The answers are checked against node in a fresh realm.
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

const SLOW = 300_000;

/** `out`: what writing each of `values` as `member` answers, in sloppy and in strict code, and what a read then finds. */
const writes = (member: string, values: string) => `
function sloppy(o, v) { o${member} = v; return typeof o + String(o${member}); }
function strict(o, v) { "use strict"; o${member} = v; return typeof o + String(o${member}); }
function tried(f, o, v) { try { return f(o, v); } catch (e) { return e.name; } }
var values = ${values};
var out = values.map(function (o) { return tried(sloppy, o, 3) + "," + tried(strict, o, 4); }).join("|");`;

const RECEIVERS = `[{}, { foo: 1 }, Object.freeze({ foo: 1 }), [1, 2, 3], function f(a) {}, Object.freeze(function () {}),
  class { static set foo(v) { this.kept = v; } static get foo() { return "kept" + this.kept; } },
  "text", 5, true, null, undefined, Symbol("s"), 7n, new String("ab"), new Uint8Array(3), new Error("e")]`;

describe("#9768 the write of a constant key", () => {
  it.each([
    ["off every kind of receiver", writes(".foo", RECEIVERS)],
    [
      "that a primitive's prototype has a setter for, or a read-only property",
      `Object.defineProperty(String.prototype, "foo", { set: function (v) { "use strict"; log.push(typeof this + v); } });
Object.defineProperty(Number.prototype, "foo", { value: 1, writable: false });
Object.defineProperty(Function.prototype, "foo", { set: function (v) { log.push("function" + v); }, get: function () { return "got"; } });
var log = [];${writes(".foo", `["text", 5, true, function () {}, {}]`)}
out += log.join();`,
    ],
    ["to length", writes(".length", RECEIVERS)],
    ["to an index", writes("[0]", RECEIVERS)],
    ["to an index behind a string's end", writes("[4]", `["text", new String("text"), [1], {}, function () {}, null]`)],
    [
      "to __proto__",
      `function set(o) { "use strict"; o.__proto__ = null; return "set"; }
function tried(o) { try { return set(o); } catch (e) { return e.name; } }
var out = ["text", 5, true, null, undefined, {}, function () {}].map(tried).join();`,
    ],
    ["to a function's name", writes(".name", RECEIVERS)],
  ])("%s", (_, source) => agreesWithNode(source, true, runnerOptions(), freshRealmOut), SLOW);

  it(
    "is no guarded key's: the source spells it, off a proxy too",
    () =>
      agreesWithNode(
        `function known(target, base) { var p = new Proxy(target, {}); p.__proto__ = base; return Object.getPrototypeOf(target) === base; }
function set(o, v) { o.__proto__ = v; }
var base = { hi: 1 }, target = {};
[new Proxy(target, {}), {}, 1].forEach(function (o) { set(o, base); });
var out = String(Object.getPrototypeOf(target) === base) + known({}, base);`,
        true,
        { ...runnerOptions(), guardKeys: true },
        freshRealmOut,
      ),
    SLOW,
  );

  it(
    "calls the shared function off a receiver that is no ordinary object",
    async () => {
      const source = `function set(o, v) { "use strict"; o.foo = v; }\n${writes(".foo", RECEIVERS)} set({}, 1);`;
      const { errors, wat } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      expect(errors.filter((error) => error.severity !== "warning")).toEqual([]);
      const shared = (name: string) =>
        watCallTargets(wat!, watFunction(wat!, name)).filter((target) => target.startsWith("__named_write"));
      expect([shared("set"), shared("sloppy")]).toEqual([["__named_write_throw"], ["__named_write_ignore"]]);
    },
    SLOW,
  );

  it(
    "is written in place in a program of functions alone, which has no initializer to own a shared one (#9789)",
    async () => {
      const source = `export function run(n) { Object.prototype.foo = n; const read = {}.foo; delete Object.prototype.foo; return read; }`;
      const build = await compilePreparedBenchmark(typedEntryProgram(source, [{ name: "run", arity: 1 }]), {
        target: "standalone",
      });
      if (!build.ok) throw new Error(build.error);
      const { exports } = new WebAssembly.Instance(new WebAssembly.Module(build.binary as BufferSource));
      expect([1, 7].map((n) => (exports.run as (n: number) => number)(n))).toEqual([1, 7]);
    },
    SLOW,
  );
});
