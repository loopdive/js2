// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9787 — `Object.getOwnPropertyNames` of a built-in object that the realm holds in part, and `Object.freeze` and
// `Object.seal` of the global object.
import { describe, expect, it } from "vitest";
import { ordinaryRealmOut, scriptRealmOut } from "./helpers/node-out.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { stopOf } from "./helpers/two-realms.js";

const SLOW = 300_000;
const agree = (rows: Readonly<Record<string, string>>, node: (body: string) => string) => {
  for (const [title, body] of Object.entries(rows))
    it(title, () => agreesWithNode(`let out = "";\n${body}`, true, runnerOptions(), node), SLOW);
};
const names = (list: string) => `
  var list = ${list};
  for (var object of list) out += Object.getOwnPropertyNames(object).sort().join() + ";";`;

describe("#9787 the names of a built-in object the realm holds in part", () => {
  agree(
    {
      "of prototypes held in variables": names("[String.prototype, Array.prototype, Set.prototype]"),
      "of what the typed arrays share": names("[Object.getPrototypeOf(Int8Array.prototype), Int8Array.prototype]"),
      "beside a property the program adds and one it deletes": `
      Set.prototype.extra = 1;
      delete Set.prototype.clear;
      ${names("[Set.prototype]")}`,
      "that a program reads each property of": `
      for (var name of Object.getOwnPropertyNames(Set.prototype)) out += typeof name + (name in Set.prototype);`,
    },
    scriptRealmOut,
  );
});

describe("#9787 an integrity level of the global object", () => {
  agree(
    {
      "frozen: no var, implicit global or built-in changes": `
        var a = 1; { var inner = 2; } for (var i = 0; i < 3; i++) a += i;
        Object.freeze(this);
        made = 1; a = 9; inner = 9; i = 9; Math = 9; parseInt = 9;
        out += [typeof made, a, inner, i, typeof Math, typeof parseInt, Math.max(1, 2)].join();
        out += [delete this.a, delete this.Math, Object.isExtensible(this)].join();`,
      "frozen: a strict write throws, and a lexical binding still changes": `
        var a = 1; let free = 1;
        Object.freeze(globalThis);
        (function () { "use strict"; try { a = 2; } catch (error) { out += error.name; } })();
        free = 2; out += free + a;`,
      "sealed: a property keeps its value writable": `
        var a = 1; function f() { return a; }
        Object.seal(this);
        a = 2; made = 1; Math = 5;
        out += [f(), typeof made, Math, delete this.a, delete this.Math].join();`,
      "an accessor of a frozen object is still called": `
        var held = 1;
        Object.defineProperty(this, "at", { get: function () { return held; }, set: function () { out += "set"; }, configurable: true });
        Object.freeze(this);
        at = 3; out += at + String(delete this.at);`,
      "attributes of a built-in that bare names read": `
        out += Math.abs(-1);
        Object.defineProperty(this, "Math", { writable: false });
        Math = 1; out += typeof Math + Math.abs(-2);`,
    },
    ordinaryRealmOut,
  );

  it(
    "stops where a function's binding is written, which the level would not reach",
    async () => {
      const [stop] = await stopOf("function f() {}\nObject.freeze(this);\nf = 1;");
      expect(stop).toContain("unmodelled:%GlobalObject%");
    },
    SLOW,
  );
});
