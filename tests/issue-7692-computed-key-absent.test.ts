// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7692 — on the Prepared path a run-time string key the receiver's chain lacks is an ordinary absent key (a read
// answers `undefined`, a write creates it, a delete answers `true`), unless it names a member the realm left out of a
// built-in object on that chain (`js.object.unheld`): then the access is the run-time abort, never a wrong answer. A
// write counts only a left-out member that would stop it creating the receiver's own property (`__proto__`).
//
// Each program computes the string `out` and is checked against node in a fresh realm, with a wrong answer that must
// throw (tests/helpers/prepared-node-agreement.ts). Sub-checks are batched per program: each compile costs seconds.
import { describe, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const UNPINNED_KEY =
  "a computed string key the receiver's chain lacks: it may name a built-in member the realm did not hold";

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);
const aborts = (body: string, reason?: string) => abortsAtRunTime(body, runnerOptions(), reason, freshRealmOut);

/** The run-time key `text`, built from its characters so no constant key of the program spells it. */
const runTimeKey = (name: string, text: string) =>
  `var ${name} = String.fromCharCode(${[...text].map((c) => c.charCodeAt(0)).join(", ")});`;

describe("#7692 — an absent run-time key agrees with node", () => {
  it.each([
    [
      "a dictionary: write, overwrite, read, a missing key, hasOwnProperty, delete",
      `var d = {};
function put(k, v) { d[k] = v; } function get(k) { return d[k]; } function del(k) { return delete d[k]; }
put("a", 1); put("b", 2); put("a", 3);
var out = get("a") + "," + get("b") + "," + String(get("c")) + "," + d.hasOwnProperty("a") + d.hasOwnProperty("c")
  + "," + del("zz") + del("b") + String(get("b")) + d.hasOwnProperty("b");`,
    ],
    [
      "keys named like Object.prototype's members: written, then read back as own properties",
      `var d = {}; function put(k, v) { d[k] = v; } function get(k) { return d[k]; }
put("toString", 1); put("hasOwnProperty", 2); put("constructor", 3); put("valueOf", 4);
var out = "" + get("toString") + get("hasOwnProperty") + get("constructor") + get("valueOf");`,
    ],
    [
      "a held member read by a run-time key",
      `var d = {}; function get(k) { return d[k]; }
var out = typeof get("hasOwnProperty") + String(d.hasOwnProperty("x"));`,
    ],
    [
      "numeric-string keys on objects and arrays",
      `var o = {}, a = [9]; function put(r, k, v) { r[k] = v; } function get(r, k) { return r[k]; }
put(o, "1", "a"); put(o, "01", "b"); put(o, "1.5", "c"); put(o, "-0", "d");
put(a, "1", "e"); put(a, "01", "f"); put(a, "1.5", "g"); put(a, "-0", "h");
var out = get(o, "1") + get(o, 1) + get(o, "01") + get(o, 1.5) + get(o, "-0") + String(get(o, 0)) + "|"
  + get(a, 1) + get(a, "01") + get(a, "1.5") + get(a, "-0") + get(a, -0) + a.length + String(get(a, "02"));`,
    ],
    [
      "array and function receivers with an absent ordinary key",
      `var a = [1], f = function () {}; function get(r, k) { return r[k]; } function put(r, k, v) { r[k] = v; }
${runTimeKey("z", "zzz")}
var out = String(get(a, z)) + String(get(f, z)); put(a, z, 1); put(f, z, 2); out += get(a, z) + get(f, z);`,
    ],
    [
      "a user prototype chain and an Object.create(null) dictionary",
      `function P() {} P.prototype.x = 1; var o = new P(); var n = Object.create(null);
function get(r, k) { return r[k]; } function put(r, k, v) { r[k] = v; }
put(n, "toString", "t"); put(n, "a", "b"); put(o, "y", 2);
var out = get(o, "x") + "," + get(o, "y") + "," + String(get(o, "w")) + "," + String(get(P.prototype, "y"))
  + "," + get(n, "toString") + get(n, "a") + String(get(n, "c"));`,
    ],
    [
      "an acorn-shaped keyword table",
      `var keywords = {}; function TokenType(label) { this.label = label; }
function kw(name) { return keywords[name] = new TokenType(name); }
var words = ["with", "catch", "map", "constructor", "if", "toString"];
for (var i = 0; i < words.length; i++) kw(words[i]);
function look(name) { var t = keywords[name]; if (t === undefined) return "-"; return t.label; }
var out = look("with") + look("catch") + look("map") + look("constructor") + look("toString") + look("nope");`,
    ],
  ])("%s", async (_label, body) => agrees(body), SLOW);
});

describe("#7692 — a run-time key naming a member the realm left out aborts", () => {
  it.each([
    ["Object.prototype's toString", `var d = {}; ${runTimeKey("k", "toString")} var out = typeof d[k];`],
    ["Object.prototype's constructor", `var d = {}; ${runTimeKey("k", "constructor")} var out = typeof d[k];`],
    ["Object.prototype's valueOf", `var d = {}; ${runTimeKey("k", "valueOf")} var out = typeof d[k];`],
    [
      "a __proto__ write (an accessor, never an own data property)",
      `var d = {}; ${runTimeKey("k", "__proto__")} d[k] = { z: 1 }; var out = String(d.z);`,
    ],
    [
      "an Array.prototype method the program does not spell",
      `var a = [1]; ${runTimeKey("k", "map")} var out = typeof a[k];`,
    ],
    [
      "a Function.prototype method the program does not spell",
      `var f = function () {}; ${runTimeKey("k", "apply")} var out = typeof f[k];`,
    ],
    ["a delete of an unheld member's key", `var d = {}; ${runTimeKey("k", "toString")} var out = String(delete d[k]);`],
    // On the built-in object itself the write would replace the left-out member, keeping its attributes.
    [
      "a write of a member the realm left out of the receiver itself",
      `var p = Array.prototype; ${runTimeKey("k", "map")} p[k] = 1; var out = String(p[k]);`,
    ],
  ])("%s", async (_label, body) => aborts(body, UNPINNED_KEY), SLOW);

  // An identity-only object (a constructor) aborts in the kernel on an own miss, before the realm is asked. (`Math` is
  // no value on the Prepared path: a computed read of it is refused before it runs.)
  it.each(["Array", "Object"])(
    "%s with an absent key",
    (ctor) => aborts(`${runTimeKey("k", "zzz")} var out = String(${ctor}[k]);`),
    SLOW,
  );
});
