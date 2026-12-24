// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8876 — on the Prepared path a run-time key that equals one of V8's own error keys (`stack`, `stackTraceLimit`, ...) is
// an ordinary key of a receiver whose prototype chain holds no error and no Error constructor, also in a program that
// makes errors. On a chain that does, the realm lacks what V8 answers, and the access stops. Each program computes
// `out`; a fresh realm of node evaluates the same source for the answer.
import { describe, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;
const UNPINNED_KEY =
  "a computed string key the receiver's chain lacks: it may name a built-in member the realm did not hold";
/** `STACK` and the constructor's keys, which no constant of the program spells, and one error the program makes. */
const KEYS = `var STACK = ["sta", "ck"].join(""), LIMIT = ["stackTrace", "Limit"].join("");
var CAPTURE = ["capture", "StackTrace"].join(""), PREPARE = ["prepareStack", "Trace"].join("");
var error = new Error("m");
function get(o, k) { return o[k]; } function put(o, k, v) { o[k] = v; }
`;

describe("#8876 — V8's error keys on a receiver that is no error", () => {
  it.each([
    [
      "a table: read, write, read back, delete",
      `var t = {}, out = "", keys = [STACK, LIMIT, CAPTURE, PREPARE];
for (var i = 0; i < keys.length; i++) {
  out += String(get(t, keys[i])); put(t, keys[i], i); out += get(t, keys[i]);
  out += String(delete t[keys[i]]) + String(get(t, keys[i])) + ";";
}`,
    ],
    [
      "an instance, an array, a function, Object.prototype",
      `function T() { this.b = 1; }
var out = [get(new T(), STACK), get([1], STACK), get(function () {}, STACK), get(Object.prototype, LIMIT)].map(String).join();`,
    ],
    [
      "a key the program stored first, enumerated and in JSON",
      `var o = {}, out = ""; o[STACK] = 1; o.b = 2; for (var k in o) out += k + o[k]; out += JSON.stringify(o);`,
    ],
    [
      "Error.prototype and an object that inherits from it, which have no [[ErrorData]]",
      `function E() {} E.prototype = Object.create(Error.prototype);
var out = [get(Error.prototype, STACK), get(new E(), STACK), get(new E(), LIMIT)].map(String).join();`,
    ],
    [
      "each key where V8 has the other: an error's `stackTraceLimit`, the constructor's `stack`",
      `var out = String(get(error, LIMIT)) + String(get(Error, STACK));`,
    ],
    [
      "a write to a NativeError constructor over the writable key it inherits",
      `put(TypeError, LIMIT, 5); var out = String(TypeError.hasOwnProperty(LIMIT)) + get(TypeError, LIMIT);`,
    ],
    [
      "an error's `stack` the program defined",
      `Object.defineProperty(error, STACK, { value: 4 }); var out = String(get(error, STACK));`,
    ],
  ])("%s", async (_, source) => agreesWithNode(KEYS + source, true, runnerOptions(), freshRealmOut), SLOW);
});

describe("#8876 — the same keys on an error or an Error constructor stop", () => {
  it.each([
    ["a read of an error", `var out = typeof get(error, STACK);`],
    ["a read of an error the realm threw", `var out; try { null.x; } catch (e) { out = typeof get(e, STACK); }`],
    ["a read of an AggregateError", `var out = typeof get(new AggregateError([]), STACK);`],
    ["a read of a subclass's instance", `class E extends Error {} var out = typeof get(new E(), STACK);`],
    [
      "a read of an instance whose prototype is an error",
      `function E() {} E.prototype = error; var out = typeof get(new E(), STACK);`,
    ],
    [
      "a read of an object given an error as its prototype",
      `var o = {}; Object.setPrototypeOf(o, error); var out = typeof get(o, STACK);`,
    ],
    ["a read of a proxy of an error", `var out = typeof get(new Proxy(error, {}), STACK);`],
    ["a write to an error", `put(error, STACK, 5); var out = "";`],
    [
      "a write to an object that inherits from an error, whose setter V8 calls",
      `put(Object.create(error), STACK, 5); var out = "";`,
    ],
    ["a delete of an error's", `var out = String(delete error[STACK]);`],
    ["a read of Error", `var out = typeof get(Error, LIMIT);`],
    ["a read of a NativeError constructor", `var out = typeof get(TypeError, CAPTURE);`],
    ["a read of a subclass", `class E extends Error {} var out = typeof get(E, LIMIT);`],
    ["a write to Error", `put(Error, PREPARE, 5); var out = "";`],
  ])(
    "%s",
    async (_, source) => {
      await abortsAtRunTime(KEYS + source, runnerOptions(), UNPINNED_KEY, freshRealmOut);
    },
    SLOW,
  );
});
