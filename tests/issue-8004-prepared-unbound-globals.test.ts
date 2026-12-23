// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8004 — on the Prepared path a name the program binds nowhere and the realm does not hold resolves through the
// global object when the read runs (§9.1.1.2.1 HasBinding is HasProperty), wherever the closed-world proof that no
// code creates it fails (here: the program reads a prototype and hands the global object on). `typeof` of a missing
// one is "undefined", any other read throws a ReferenceError, and a property code creates on Object.prototype is
// found, as one it creates on the global object under a key no source spells. The names the realm does not hold include
// the later TypedArray constructors and the hosts' globals (`structuredClone`), as the test262 harness's feature tests
// expect. Node's answers come from a fresh realm, which has no host's globals; it drops Float16Array, which this realm
// does not hold but Node 24+ ships (CI runs Node 25), so the oracle models this realm.
import { afterEach, expect, it, vi } from "vitest";
import {
  agreesWithNode,
  freshRealmOut,
  refusal,
  runPrepared,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const thisRealmOut = (body: string) => freshRealmOut(`delete this.Float16Array;\n${body}`);
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), thisRealmOut);
// Defeats the closed-world proof: a prototype read and the global object handed on.
const OPEN_WORLD = `var P = Object.getPrototypeOf({}); var g = this;`;

it(
  "typeof of an unheld global is undefined and a guarded read never runs",
  async () =>
    agrees(`${OPEN_WORLD}
var list = [Float64Array];
if (typeof Float16Array !== "undefined") list.push(Float16Array);
var out = typeof Float16Array + "|" + typeof structuredClone + "|" + typeof setTimeout + "|" + typeof process + "|" +
  typeof notDeclaredAnywhere + "|" + list.length;`),
  SLOW,
);

it(
  "a read of a missing global throws a ReferenceError",
  async () =>
    agrees(`${OPEN_WORLD}
function t(f) { try { f(); return "ok"; } catch (e) { return e instanceof ReferenceError ? "R" : "?"; } }
var out = t(function () { return Float16Array; }) + t(function () { return notDeclaredAnywhere; }) +
  t(function () { return structuredClone; });`),
  SLOW,
);

it(
  "a property code creates on Object.prototype under a computed key is the binding",
  async () =>
    agrees(`${OPEN_WORLD}
var before = typeof inheritedName;
P["inherited" + "Name"] = "i";
var out = before + "|" + typeof inheritedName + "|" + inheritedName;`),
  SLOW,
);

it(
  "a call of a name nothing binds calls the global object's property, and a guarded call never runs",
  async () =>
    agrees(`${OPEN_WORLD}
function detach(buffer) {
  if (typeof structuredClone !== "function") { buffer.detached = true; return; }
  structuredClone(buffer, { transfer: [buffer] });
}
var b = {}; detach(b);
P["shout" + "Name"] = function (x) { return x + "!"; };
var threw = "";
try { notAFunctionAnywhere(1); } catch (e) { threw = e instanceof ReferenceError ? "R" : "?"; }
var out = b.detached + "|" + shoutName("a") + "|" + threw;`),
  SLOW,
);

it(
  "a write of the global object under a computed key creates the binding, a delete removes it",
  async () =>
    agrees(`${OPEN_WORLD}
var key = "created" + "Later", before = typeof createdLater; g[key] = 4;
var out = before + typeof createdLater + createdLater + (key in g) + delete g[key] + typeof createdLater;`),
  SLOW,
);

it(
  "the realm holds the BigInt TypedArray constructors, and no Float16Array",
  async () => {
    const source = `${OPEN_WORLD}
var held = [];
if (typeof BigInt64Array !== "undefined") held.push(BigInt64Array);
if (typeof BigUint64Array !== "undefined") held.push(BigUint64Array);
if (typeof Float16Array !== "undefined") held.push(Float16Array);
if (held.length !== 2) throw 1;`;
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  },
  SLOW,
);

it(
  "a call of a name nothing binds, in a program that creates no function value, is refused by name",
  async () =>
    expect(await refusal(`${OPEN_WORLD} try { missingFn(1); } catch (e) {}`, runnerOptions())).toContain(
      'direct call to "missingFn" has no exact AST-site plan',
    ),
  SLOW,
);
