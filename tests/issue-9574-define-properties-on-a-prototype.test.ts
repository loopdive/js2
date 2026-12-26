// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9574) Object.defineProperties on Object.prototype, against node.
import { afterEach, describe, expect, it } from "vitest";
import {
  OBJECT_FAMILY_ROOT_KEYS,
  OBJECT_PROTOTYPE_KEYS,
  nativeObjectPrototypeMethod,
} from "../src/ir/program/builtin-prototype-keys.js";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  runnerOptions,
  yieldToRpc,
} from "./helpers/prepared-node-agreement.js";

afterEach(yieldToRpc);

/** In a realm of its own: the programs change Object.prototype. */
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

describe("#9574 Object.defineProperties on Object.prototype", { timeout: 300_000 }, () => {
  it("finds every key of the root held by a realm that is asked for it, as the guards assume", () =>
    expect(
      [...OBJECT_PROTOTYPE_KEYS].filter(
        (key) => nativeObjectPrototypeMethod(key) === undefined && !OBJECT_FAMILY_ROOT_KEYS.has(key),
      ),
    ).toEqual([]));

  it("defines keys the prototype holds and new ones", () =>
    agrees(`
var out = "";
var added = { zork: { value: 1, configurable: true }, toString: { value: function () { return "mine"; }, writable: true } };
out += (Object.defineProperties(Object.prototype, added) === Object.prototype) + " " + {}.zork + " " + String({});
out += " " + Object.keys({}).length;
try { Object.defineProperties(Object.prototype, { zork: 1 }); } catch (e) { out += " " + e.name; }
out += " " + Object.defineProperties({}, { a: { value: 2, enumerable: true } }).a;
`));

  it("defines Symbol keys, also those of a proxy", () =>
    agrees(`
var key = Symbol("key"), map = { a: { value: 1 } };
map[key] = { value: 2 };
Object.defineProperties(Object.prototype, map);
var out = {}.a + " " + {}[key];
Object.defineProperties(Object.prototype, new Proxy({ b: { value: 3 } }, {}));
out += " " + {}.b;
`));

  it("leaves instanceof as it is where the target is unknown", () =>
    agrees(`
var symbol = Symbol("x"), prototype = Object.prototype;
function C() {}
function define(target, map) { return Object.defineProperties(target, map); }
define({}, { a: { value: 1 } });
var out = String(new C() instanceof C);
`));

  it("changes a property the source names only by a computed key, keeping its attributes", () =>
    agrees(`
var root = Object.getPrototypeOf({}), map = {}, key = ["toLocale", "String"].join("");
map[key] = { value: 1 };
Object.defineProperties(root, map);
var out = {}[key] + " ";
root[key] = 5;
out += {}[key];
`));

  it("aborts at Function.prototype, whose realm lacks some keys", () =>
    abortsAtRunTime(
      `var out = String(Object.defineProperties(Function.prototype, { own: { value: 1 } }).own);`,
      runnerOptions(),
      "an own-property operation on Function.prototype with a key the realm's may lack",
      freshRealmOut,
    ));
});
