// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9757) localeCompare of canonically equivalent strings, and HasProperty of a TypedArray whose prototype is a proxy.
import { expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { prints } from "./helpers/prepared-print-agreement.js";

const SLOW = 180_000;

it.each([
  [
    "localeCompare of canonically equivalent strings",
    `var pairs = [["o\\u0308", "\\u00f6"], ["\\u00e4\\u0323", "a\\u0323\\u0308"], ["\\u1111\\u1171\\u11B6", "\\uD4DB"],
  ["\\u212b", "A\\u030A"], ["x\\u031B\\u0323", "x\\u0323\\u031B"], ["\\u2126", "\\u03a9"], ["\\u212a", "K"]];
var out = [pairs.map(function (p) { return p[0].localeCompare(p[1]); }).join(), "a\\u0308b".localeCompare("\\u00e4b"),
  "ab".localeCompare("aB"), "b".localeCompare("a"), "a".localeCompare("b"), "a1".localeCompare("a_")].join("|");`,
  ],
  [
    "HasProperty of a TypedArray below a proxy",
    `var log = [], proxy = new Proxy(Uint8Array.prototype, { has(t, k) { log.push(String(k)); return k === "yes" || k in t; } });
function asked(s) {
  Object.setPrototypeOf(s, proxy);
  Object.defineProperty(s, "own", { value: 1 });
  return [Reflect.has(s, "yes"), "no" in s, 0 in s, 7 in s, "-0" in s, "1.5" in s, "NaN" in s, "length" in s, Symbol.iterator in s,
    "own" in s, Object.getPrototypeOf(s) === proxy, s[0]].join();
}
var out = asked(new Uint8Array([6, 7])) + "|" + log.join();`,
  ],
  [
    "an abrupt trap, and the elements of an heir",
    `var proxy = new Proxy({}, { has() { throw new RangeError("e"); } }), s = new Float64Array(2), out = "";
Object.setPrototypeOf(s, proxy);
try { Reflect.has(s, "foo"); } catch (e) { out = e.name; }
var heir = Object.create(s); out += [1 in heir, 2 in heir, heir[1]].join();`,
  ],
  [
    "an element of an instance whose class takes the proxy",
    `class Heir extends Uint8Array {} var value = new Heir([4]);
Object.setPrototypeOf(Heir.prototype, new Proxy(Uint8Array.prototype, {})); var out = [value[0], 0 in value, 4 in value, "fill" in value, "z" in value].join();`,
  ],
  [
    "in of a function below a TypedArray, where a proxy is above another",
    `var s = new Uint8Array(2), f = Object.setPrototypeOf(function () {}, s), t = Object.setPrototypeOf(new Uint8Array(1), new Proxy({ a: 1 }, {}));
     var out = [0 in f, 5 in f, "name" in f, "a" in t, 0 in t, "b" in t].join();`,
  ],
])("agrees with Node: %s", (_name, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut), SLOW);

it(
  "asks no other object for a prototype that the realm cannot name",
  () =>
    prints(
      `var linked = Object.setPrototypeOf({}, new Proxy({ z: 1 }, {})), s = new Uint8Array(1);
print(["log" in console, Reflect.has(console, "log"), "z" in linked, "fill" in s].join());`,
      ["true,true,true,true"],
    ),
  SLOW,
);

const LINKED = "var out = 0, s = new Uint8Array(1); Object.setPrototypeOf(s, new Proxy({ z: 3 }, {}));";
it.each([
  ["a read through the proxy", `${LINKED} s.z;`],
  ["a write through the proxy", `${LINKED} s.z = 1;`],
  ["instanceof", `${LINKED} try { s instanceof Object; } catch (e) {}`],
  ["isPrototypeOf", `${LINKED} try { Object.prototype.isPrototypeOf(s); } catch (e) {}`],
  ["a prototype of another object", `${LINKED} try { Object.setPrototypeOf({}, s); } catch (e) {}`],
  ["HasProperty of an heir", `${LINKED} "z" in Object.create(s);`],
])(
  "stops, never with a wrong answer: %s",
  (_name, body) => abortsAtRunTime(body, runnerOptions(), undefined, freshRealmOut),
  SLOW,
);

it(
  "holds the composition tables only where the source spells a decomposed character",
  async () => {
    const size = async (text: string) => {
      const result = await compileAfterRpc(`var out = "a".localeCompare("${text}");`, runnerOptions());
      expect(result.success).toBe(true);
      return result.binary.length;
    };
    expect((await size("a\\u0308")) - (await size("\\u00e4"))).toBeGreaterThan(50_000);
  },
  SLOW,
);
