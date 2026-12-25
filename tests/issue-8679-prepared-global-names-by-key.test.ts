// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8679 — a built-in the source names beside the global object (`write(globalThis, "Map", 5)`) is a property of that
// object, and once code may write it, a bare `Map` reads the property. A write the front end cannot tie to a name
// aborts, so no bare name answers a replaced built-in.
import { describe, expect, it } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  refusal,
  runnerOptions,
  scriptRealmOut,
} from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const HELPERS = `var out = "";
function own(o, k) { return Object.getOwnPropertyDescriptor(o, k); }
function set(o, k, v) { o[k] = v; }
function drop(o, k) { return delete o[k]; }
function thrown(f) { try { f(); return "none"; } catch (e) { return e.name; } }
`;
const agrees = (body: string) => agreesWithNode(HELPERS + body, true, runnerOptions(), scriptRealmOut);

describe("#8679 the global object's built-ins by a spelled key", () => {
  it(
    "holds the attributes and the value of each name",
    () =>
      agrees(
        ["Map", "Error", "TypeError", "Math", "Reflect", "Symbol", "JSON", "Function"]
          .map(
            (name) => `var d = own(this, "${name}");
out += [d.value === ${name}, d.writable, d.enumerable, d.configurable, "${name}" in this] + ";";`,
          )
          .join("\n"),
      ),
    SLOW,
  );

  it.each(["Map", "JSON", "Function"])(
    "reads a replaced and a deleted %s from the object",
    (name) =>
      agrees(`var saved = ${name};
set(this, "${name}", 5); out += typeof ${name} + ${name};
set(this, "${name}", saved); out += ${name} === saved;
out += drop(this, "${name}") + typeof ${name} + own(this, "${name}") + thrown(function () { ${name}; });`),
    SLOW,
  );

  it(
    "calls and constructs a replacement",
    () =>
      agrees(`set(globalThis, "Date", function () { this.at = 7; }); out += new Date().at;
set(globalThis, "Math", { max: function () { return 9; } }); out += Math.max(1, 2);`),
    SLOW,
  );

  it(
    "reads and calls an unreplaced built-in the program may write",
    () =>
      agrees(`out += own(this, "Array").value === Array; out += Array.isArray([]) + ([] instanceof Array);
out += own(this, "String").value(5) + String(6);`),
    SLOW,
  );

  // Without the helpers no code may write the names, so a bare reference stays the built-in.
  it.each([
    [
      "a member written through the value",
      `var d = Object.getOwnPropertyDescriptor(this, "Math"); d.value.max = 5; var out = typeof Math.max;`,
    ],
    [
      "a presence test beside a computed write",
      `var out = "", q = {}; q["a" + out] = 1; out += "Map" in this; out += new Map([[1, 2]]).get(1);
out += ("Object" in globalThis) + Object.keys(q).join();`,
    ],
    [
      "a valueless var of a stored name",
      `var Math; var out = typeof Object.getOwnPropertyDescriptor(this, "Math").value + Math.max(1, 2);`,
    ],
    [
      "(#9304) a constant of Math, and its keys, beside a write by a composed key",
      `function f() { return globalThis.Math; } var q = {}; q["a" + 1] = 1;
var out = Math.PI + Math.max(1, 2) + Object.getOwnPropertyNames(Math).length * 0 + globalThis.Math.E + "";`,
    ],
    [
      "(#9304) a name a with body reads",
      `function f() { return globalThis.Map; } var o = { Map: 1 };
with (o) { var r = Map; } var out = r + "," + new Map([[1, 2]]).size;`,
    ],
    [
      "a construction",
      `var out = typeof Object.getOwnPropertyDescriptor(this, "Map").value; out += new Map([[1, 2]]).get(1);`,
    ],
  ])(
    "keeps a name no code writes: %s",
    (_label, body) => agreesWithNode(body, true, runnerOptions(), scriptRealmOut),
    SLOW,
  );

  it(
    "(#9304) reads members of the global object as values",
    () =>
      agrees(
        ["Array", "Error", "JSON", "Function"]
          .map((name) => `out += [globalThis.${name} === ${name}, this["${name}"] === ${name}] + ";";`)
          .join("\n") +
          `var M = globalThis.Map; out += new M([[1, 2]]).size + new globalThis.Map([[1, 2]]).size;
out += globalThis.Math.max(1, 2);
set(globalThis, "JSON", 5); out += globalThis.JSON;`,
      ),
    SLOW,
  );

  it.each([
    ["an initialized var", `var Map = 5; out = typeof own(this, "Map").value;`],
    ["a var written by key", `var JSON = 5; set(globalThis, "JSON", 6); out = JSON;`],
    ["a pattern's var", `var { Map } = { Map: 3 }; out = typeof own(this, "Map").value;`],
  ])(
    "refuses %s of a name the object stores",
    async (_label, body) => {
      expect(await refusal(HELPERS + body, runnerOptions())).toMatch(/script var '\w+' binds the global's existing/);
    },
    SLOW,
  );

  it(
    "keeps a var no key reads, and one of a function",
    () =>
      agrees(`var Map = 5; out += typeof Map;
function f() { var JSON = 3; return JSON; } out += f() + typeof own(this, "JSON").value;`),
    SLOW,
  );

  it.each([
    [
      "a write by a name it does not see beside the object",
      `(function (g) { set(g, "JSON", 5); })(globalThis); out = typeof JSON;`,
    ],
    ["(#9304) a member of the object that is also a var", `var Map = 5; out = globalThis.Map;`],
    ["a computed read beside a var of a built-in", `var k = "JSON"; var JSON = 5; out = typeof globalThis[k];`],
  ])(
    "aborts for %s",
    async (_label, body) => {
      const source = HELPERS + body;
      expect(await abortsAtRunTime(source, runnerOptions(), undefined, freshRealmOut)).toContain(
        "unmodelled:%GlobalObject%",
      );
    },
    SLOW,
  );
});
