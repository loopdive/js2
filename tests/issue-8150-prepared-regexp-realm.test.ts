// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8150 — the realm's %RegExp% modelled whole, %RegExp.prototype% written through its guard, and a for-in over a
// partially materialized prototype, through the Prepared standalone path.
import { afterEach, it, vi } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  preparedOptions,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 180_000;
const inFreshRealm = (body: string) => agreesWithNode(body, true, preparedOptions(), freshRealmOut);

it(
  "%RegExp%'s own keys are its row's: a key it does not own misses, a write takes effect, a for-in lists it",
  async () =>
    inFreshRealm(`var key = "noSuchStatic";
var out = typeof RegExp + RegExp.length + RegExp.name + (RegExp.prototype.constructor === RegExp) + RegExp[key];
out += "," + RegExp.hasOwnProperty(key) + ("call" in RegExp);
RegExp[key] = 5;
var keys = []; for (var k in RegExp) keys.push(k);
out += "," + RegExp[key] + RegExp.hasOwnProperty(key) + keys.join("|") + delete RegExp[key] + RegExp[key];`),
  SLOW,
);

it(
  "a delete or define on %RegExp.prototype% takes effect, and a for-in walks it and the RegExps it reaches",
  async () =>
    inFreshRealm(`var proto = RegExp.prototype;
var out = "" + proto.hasOwnProperty("ignoreCase") + proto.propertyIsEnumerable("ignoreCase");
var seen = 0; for (var p in proto) { if (p === "ignoreCase") seen++; }
out += seen + delete proto.ignoreCase + proto.hasOwnProperty("ignoreCase") + /a/i.ignoreCase;
Object.defineProperty(proto, "prop", { value: 1001, writable: true, enumerable: true, configurable: true });
var regObj = new RegExp("b", "g"); regObj.own = 1;
// A built-in property the realm does not store (Annex B compile) still hides an inherited one of its name.
Object.prototype.compile = 1; Object.prototype.test = 2; Object.prototype.late = 3;
var keys = []; for (var q in regObj) keys.push(q);
out += "," + regObj.prop + regObj.hasOwnProperty("prop") + keys.join("|");`),
  SLOW,
);

it(
  "a for-in walks the other partially materialized prototypes (Date.prototype, Math)",
  async () =>
    inFreshRealm(`Object.prototype.getTime = 1; Object.prototype.inherited = 2;
var keys = []; for (var k in new Date(0)) keys.push(k);
var out = keys.join("|");
keys = []; for (var m in Math) keys.push(m);
out += "," + keys.join("|");`),
  SLOW,
);

it(
  "%RegExp%'s legacy statics are known but unmodelled: a read aborts instead of missing",
  async () => {
    const match = `/(b)/.exec("abc");\n`;
    await abortsAtRunTime(
      `${match}var out = typeof RegExp.$1 + RegExp.input;`,
      runnerOptions(),
      undefined,
      freshRealmOut,
    );
    await abortsAtRunTime(`${match}var k = "$1"; var out = "" + RegExp[k];`, runnerOptions(), undefined, freshRealmOut);
    // A key the program spells holds its accessor: the property is there, as in node.
    await inFreshRealm(`var out = "" + RegExp.hasOwnProperty("lastMatch") + RegExp.hasOwnProperty("$9");`);
  },
  SLOW,
);

it(
  "a RegExp's protocol is the realm's until a write changes %RegExp.prototype%, then replace and split abort",
  async () => {
    const before = `var out = "aXbX".replace(/X/g, "-") + "aXbX".split(/X/).length;`;
    await agreesWithNode(before);
    await abortsAtRunTime(
      `${before}\ndelete RegExp.prototype.global;\nout += "aXbX".replace(/X/g, "-");`,
      runnerOptions(),
      undefined,
      freshRealmOut,
    );
    await abortsAtRunTime(
      `Object.defineProperty(RegExp.prototype, "flags", { get: function () { return ""; } });\nvar out = "aXbX".split(/X/);`,
      runnerOptions(),
      undefined,
      freshRealmOut,
    );
  },
  SLOW,
);
