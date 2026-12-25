// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9137) The walk of JSON.parse's reviver over the objects a reviver puts into the result.
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

/** `out` after a walk whose first member, a 0, replaces the second with `value`; the reviver then answers `answer`. */
const replacing = (value: string, answer: string) =>
  `var log = [], value = ${value}; JSON.parse("[0,0]", function (k, v) {
     if (k === "0" && v === 0) this[1] = value; return v === value ? v : ${answer}; });`;

const LOGGING = `{
  get(t, k, r) { log.push("get " + String(k)); return Reflect.get(t, k, r); },
  ownKeys(t) { log.push("keys"); return Reflect.ownKeys(t); },
  getOwnPropertyDescriptor(t, k) { log.push("own " + k); return Reflect.getOwnPropertyDescriptor(t, k); },
  defineProperty(t, k, d) { log.push("define " + k + JSON.stringify(d)); return Reflect.defineProperty(t, k, d); },
  deleteProperty(t, k) { log.push("delete " + k); return delete t[k]; } }`;

describe("#9137 a reviver's walk", () => {
  it.each([
    [
      "a proxy of an array",
      `${replacing(`new Proxy([1, [2]], ${LOGGING})`, "v === 2 ? undefined : v")} var out = log.join();`,
    ],
    [
      "a proxy of an object",
      `${replacing(`new Proxy({ a: 1, b: 2 }, ${LOGGING})`, "v === 2 ? undefined : v")} var out = log.join();`,
    ],
    [
      "a refusing and a revoked proxy",
      `${replacing("new Proxy([1], { defineProperty() { return false; }, deleteProperty() { return false; } })", "k")}
       var out = value[0], r = Proxy.revocable([], {}); r.revoke();
       try { JSON.parse("[0,0]", function (k, v) { this[1] = r.proxy; return v; }); } catch (e) { out += e.name; }`,
    ],
    [
      "properties that refuse the answer",
      `${replacing("Object.freeze([4, 5])", "7")} var out = value.join();
       JSON.parse("[1,2,3]", function (k, v) { if (k === "0") Object.defineProperty(this, "1", { configurable: false }); out += k + v; return 9; });
       ${replacing("[4, 5, 6]", `v === 4 ? (value.length = 1, Object.defineProperty(value, "length", { writable: false }), 7) : 8`)}
       out += value.join();`,
    ],
    [
      "an accessor becomes a data property",
      `${replacing(`Object.defineProperty({ z: 1 }, "x", { get() { return 1; }, enumerable: true, configurable: true })`, "3")}
       var out = JSON.stringify(Object.getOwnPropertyDescriptor(value, "x")) + Object.keys(value);`,
    ],
    [
      "a String object and a function with properties",
      `${replacing(`Object.assign(new String("ab"), { q: 1 })`, "7")} var out = value + value[0] + value.q;
       ${replacing(`Object.assign(function () {}, { x: 1, y: 2 })`, `k === "x" ? undefined : 7`)} out += ("x" in value) + value.y;`,
    ],
    [
      "a function whose properties are redefined, or cannot be",
      `var f = function () {}, out = ""; f.x = 1; f.y = 2; f.z = 3;
       Object.defineProperty(f, "a", { get() { return 3; }, enumerable: true, configurable: true });
       Object.defineProperty(f, "r", { value: 3, enumerable: true, configurable: true });
       JSON.parse("[0,0]", function (k, v) { if (k === "0" && v === 0) this[1] = f; if (v === f) return v;
         if (k === "x") { Object.defineProperty(f, "y", { enumerable: false }); delete f.z; Object.preventExtensions(f); } return 7; });
       ["a", "r", "x", "y", "z"].forEach(function (k) { out += k + JSON.stringify(Object.getOwnPropertyDescriptor(f, k)); });`,
    ],
    ["the elements of a TypedArray", `${replacing("new Uint8Array([4, 2])", "v + 1")} var out = value.join();`],
    [
      "the source text of what is still the parsed value",
      `var out = ""; JSON.parse('{"a":[1.0,-0,null],"a":{"b":2},"c":"x","d":3}', function (k, v, context) {
         if (k === "c") this.d = 4; out += k + Object.keys(context) + context.source + "|"; return v; });`,
    ],
    [
      "a reviver that is a proxy",
      `var out = "" + JSON.parse("[3]", new Proxy(function (k, v) { return k === "0" ? v + 1 : v; }, {}));`,
    ],
  ])("%s", { timeout: 120_000 }, (_what, source) => agreesWithNode(source, true, runnerOptions(), freshRealmOut));
});
