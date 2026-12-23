// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8266 — on the Prepared path a member of a primitive receiver is GetV's (§7.3.3): read off its wrapper prototype,
// for a property, an element and a method call alike. An open-carrier object's method is called through the same
// protocol, and a typed Boolean is thrown in its boundary box. Each program is checked against node in a fresh realm,
// once with node's answer and once with a wrong one (tests/helpers/prepared-node-agreement.ts). `T` is the test262
// harness's sloppy constructor, whose `this` makes the program hold the wrapper prototypes.
import { afterEach, expect, it, vi } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  refusal,
  runPrepared,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const CALLS = "\nvar k = function(){ return 1; }; k();";
const HARNESS = 'function T(m) { this.m = m; } new T("x");\nvar k = function(){ return 1; }; k();\n';
const agrees = (body: string) => agreesWithNode(HARNESS + body, true, runnerOptions(), freshRealmOut);

it.each([
  [
    "methods, elements and getters of primitives",
    'var out = true.toString() + false["toString"]() + (1).toString() + 1..toString() + (255).toString(16)' +
      ' + 1.1.toFixed(5) + "abc"["charAt"](1) + "abc"["length"];\n' +
      'var hex = "0123456789ABCDEF", n = 171; out += hex[(n >> 4) & 0xf] + hex[n & 0xf] + "abc"[5];\n' +
      'Object.defineProperty(Number.prototype, "x", { get: function () { "use strict"; return typeof this; } });\n' +
      'Object.defineProperty(Boolean.prototype, "y", { get: function () { return typeof this; } });\n' +
      'out += (5).x + true.y + String("abc".foo) + String((5).foo);\n' +
      'String.prototype.twice = function () { return this + this; }; out += "ab".twice() + n.toString(2);\n' +
      "try { (5).foo(); } catch (e) { out += e instanceof TypeError; }",
  ],
  [
    "a string's index keys and a strict prototype method's `this`",
    'var s = "abc"; var out = [s[-0], s["-0"], s[1.5], s["01"], s[1.0], s[3]].join("|");\n' +
      'String.prototype.t = function () { "use strict"; return typeof this; };\n' +
      'Number.prototype.u = function () { "use strict"; return this === 5; }; out += "x".t() + (5).u();',
  ],
  [
    "a primitive's method call in `+` and in conditionals",
    'var c = true; var out = "a" + true.toString() + (c ? (5).toFixed(1) : 1) + String(c ? true.toString() : 1)' +
      ' + String(c ? "abc"[1] : 0);',
  ],
  [
    "an open-carrier object's methods",
    "var s1 = {x: 1}; var out = s1.toString() + {}.toString() + Object.prototype.toLocaleString() + s1.valueOf().x;",
  ],
  [
    "a caught typed Boolean",
    'var out = ""; try { throw true; } catch (e) { out += typeof e + (e === true) + !e + String(e) + (e == 1); }\n' +
      "try { throw !1; } catch (e) { out += typeof e + (e === false) + (e == 0); }",
  ],
])("agrees with node: %s", (_name, body) => agrees(body), SLOW);

it(
  "lets an uncaught typed Boolean escape",
  async () => {
    expect(await runPrepared(HARNESS + "throw false;", runnerOptions())).toBe("threw");
  },
  SLOW,
);

it(
  "refuses a tailored toLocaleLowerCase by name",
  async () => {
    // The realm's String.prototype.toLocaleLowerCase answers only the default mapping.
    expect(await refusal('var out = "I".toLocaleLowerCase("tr");' + CALLS, runnerOptions())).toContain(
      "method call .toLocaleLowerCase(...) on string not in slice 4",
    );
  },
  SLOW,
);

// (#8474) Without a sloppy `this` or a wrapper constructor the program holds no Boolean.prototype: it stops at the read.
it(
  "aborts at a Boolean literal's method without Boolean.prototype",
  () =>
    abortsAtRunTime(
      "var out = true.toString();" + CALLS,
      runnerOptions(),
      "member read 'toString' of a boolean needs Boolean.prototype's properties",
    ),
  SLOW,
);
