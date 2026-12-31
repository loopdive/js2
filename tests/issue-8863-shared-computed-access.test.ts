// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8863 — a member access with a computed key is one shared function per read and per kind of write, unless the site
// knows the kind of the receiver or the key. The answers are checked against node in a fresh realm
// (tests/helpers/prepared-node-agreement.ts); the sharing is read from the emitted module.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunctionVersions } from "./helpers/wat-functions.js";

const SLOW = 300_000;

async function accessesOf(source: string, name: string) {
  const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  const wat = result.wat!;
  return watCallTargets(wat, watFunctionVersions(wat, name)).filter((target) => target.startsWith("__member_"));
}

const READ = `function read(o, k) { return o[k]; }
function reads(o, k) { try { return String(read(o, k)); } catch (e) { return e.name + ": " + e.message; } }`;
const WRITE = `function write(o, k, v) { o[k] = v; return o[k]; }
function strictly(o, k, v) { "use strict"; o[k] = v; return o[k]; }
function writes(f, o, k, v) { try { return String(f(o, k, v)); } catch (e) { return e instanceof TypeError ? "TypeError" : String(e); } }`;

describe("#8863 a member access with a computed key", () => {
  it.each([
    [
      "a read of the kinds of object by every kind of key, and of a string's own keys",
      `${READ}
var symbol = Symbol("own");
var key = { toString: function () { return "a"; } };
var object = { a: 1, 1: "one", true: "yes", null: "nil", undefined: "undef", "-0.5": "half" };
object[symbol] = "by symbol";
var receivers = [object, [7, 8, 9], function (a, b) {}, new Error("boom"), Object.create(object)];
var keys = ["a", 1, "1", "length", true, null, undefined, -0.5, 1.5, symbol, key, "message", "absent"];
var out = "";
for (var i = 0; i < receivers.length; i++) for (var j = 0; j < keys.length; j++) out += reads(receivers[i], keys[j]) + ";";
out += reads("text", 1) + reads("text", "2") + reads("text", "length");`,
    ],
    [
      "a read of a nullish receiver, whose error names the key",
      `${READ}
var out = [reads(undefined, "x"), reads(null, 3), reads(undefined, true), reads(null, undefined)].join("|");`,
    ],
    [
      "a getter, a setter and a Receiver up the prototype chain",
      `${READ}
${WRITE}
var base = { get twice() { return this.n * 2; }, set twice(v) { this.n = v; } };
var o = Object.create(base);
o.n = 4;
var out = [read(o, "twice"), write(o, "twice", 5), o.n, Object.keys(o).join()].join("|");`,
    ],
    [
      "a write that fails, ignored in sloppy code and thrown in strict code",
      `${WRITE}
var frozen = Object.freeze({ a: 1 }), list = Object.freeze([1]);
var targets = [frozen, list, undefined, null, function () {}];
var keys = ["a", 0, "length", "fresh"];
var out = "";
for (var i = 0; i < targets.length; i++) for (var j = 0; j < keys.length; j++)
  out += writes(write, targets[i], keys[j], 2) + "," + writes(strictly, targets[i], keys[j], 2) + ";";`,
    ],
    [
      "an array that grows, keeps a hole and is cut by its length",
      `${READ}
${WRITE}
var a = [1, 2, 3];
write(a, "3", 4);
write(a, 6, "seven");
var grown = a.length + ":" + a.join();
write(a, "length", 2);
var out = [grown, a.join(), a.length, reads(a, 5), 4 in a].join("|");`,
    ],
    [
      "a key converted once, after the receiver and before the write",
      `${WRITE}
var log = "";
var key = { toString: function () { log += "k"; return "x"; } };
var target = { set x(v) { log += "s" + v; }, get x() { log += "g"; return 1; } };
write(target, key, 3);
var out = log;`,
    ],
    [
      "a well-known symbol named at the site, in a program that reads none through a value",
      `var list = [1]; list[0] = 2;
function Three() {}
var proto = Three.prototype;
proto[Symbol.iterator] = function () { var n = 0; return { next: function () { return { done: n++ === 3, value: n }; } }; };
var out = "";
for (var x of new Three()) out += x;`,
    ],
  ])("%s", (_, source) => agreesWithNode(source), SLOW);

  it(
    "calls one function per access where neither operand's kind is known, and writes the others at the site",
    async () => {
      const source = `var list = [1]; list[0] = 2;
function shared(o, p, k) { o[k] = p[k]; p[k] = o[k]; }
function strict(o, k) { "use strict"; o[k] = 1; }
function indexed(o) { var s = 0; for (var i = 0; i < 3; i++) s += o[i]; return s; }
shared({}, list, "a"); shared(list, {}, 0); strict({}, "a"); strict(list, 0);
var out = String(indexed(list));`;
      expect(await accessesOf(source, "shared")).toEqual([
        "__member_get",
        "__member_set_ignore",
        "__member_get",
        "__member_set_ignore",
      ]);
      expect(await accessesOf(source, "strict")).toEqual(["__member_set_throw"]);
      // (#8954) What is no element of an ordinary object, (#9569) in both versions of the function.
      expect(await accessesOf(source, "indexed")).toEqual(["__member_get$guessed", "__member_get"]);
    },
    SLOW,
  );
});
