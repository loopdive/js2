// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9369 — on the Prepared path `Object.keys` and `Object.defineProperties` read the enumerable properties of the global
// object: the Script's declarations, its functions among them, and what the program added.
import { describe, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { scriptRealmOut } from "./helpers/node-out.js";

const SLOW = 300_000;

describe("#9369 — the enumerable properties of the global object", () => {
  it.each([
    [
      "Object.keys of declarations and of what was added",
      `var out, a = 1; function f() { return 5; } this.b = 2; globalThis["c" + 1] = 3; this[Symbol("s")] = 4;
Object.defineProperty(this, "h", { value: 1, configurable: true }); this.gone = 1; delete this.gone;
var g = this, keys = Object.keys(g); out = [keys.sort().join(), f()].join("|");`,
    ],
    [
      "Object.keys in a function, beside a loop's var and a repeated name",
      `var out, print = 1, window = 2; for (var i = 0; i < 2; i++) window += i; var f; function f() { return 1; }
function keys(o) { return Object.keys(o).sort().join(); } out = [keys(this), keys({ z: 1 }), window, typeof print, delete this.window].join("|");`,
    ],
    [
      "Object.getOwnPropertyNames leaves a Symbol out",
      `var out, a = 1; this[Symbol("s")] = 4; this.b = 2; out = Object.getOwnPropertyNames(this).filter(function (key) { return typeof key !== "string" || key === "a" || key === "b"; }).join();`,
    ],
    [
      "Object.defineProperties with the global object as the descriptors",
      `var out = {}, a = { value: 3, enumerable: true }; function f() {} f.value = 4; this.b = { get: function () { return 6; } };
var t = { value: 1 }; t = Object.defineProperties({}, this);
out = [Object.getOwnPropertyNames(t).sort().join(), Object.keys(t).join(), t.a, t.f, t.b, t.out].join("|");`,
    ],
    [
      "a property that is no descriptor, after a getter with the global object as this",
      `var global = this, seen = false, text = "", out = {};
delete Object.defineProperty(this, "p", { get: function () { seen = this === global; return {}; }, enumerable: true, configurable: true });
try { Object.defineProperties({}, this); } catch (e) { text = e.name; }
var target = {}; out = text + (target.p === undefined);`,
    ],
    [
      "Object.create with it, in strict code",
      `var out = {}, a = { value: 3 }; (function () { "use strict"; out = "a" + Object.create(null, globalThis).a; })();`,
    ],
  ])("%s", (_name, source) => agreesWithNode(source, true, runnerOptions(), scriptRealmOut), SLOW);
});
