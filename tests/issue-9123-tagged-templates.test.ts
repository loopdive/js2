// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const TAG = "function tag(s) { return s; }";

describe("#9123 tagged templates that run again", () => {
  it.each([
    [
      "one object per site in a function",
      `${TAG} function f() { return tag\`a\${1}b\`; } var out = "" + (f() === f());`,
    ],
    [
      "one object per site in a loop, another at another site",
      `${TAG} var a = []; for (var i = 0; i < 3; i++) a.push(tag\`x\`, tag\`x\`);
       var out = [a[0] === a[2], a[2] === a[4], a[0] === a[1], a[1] === a[5]].join();`,
    ],
    [
      "the object is frozen and holds the strings and their source",
      `${TAG} function f() { return tag\`x\\u{zz}y\${0}\\n\`; } f(); var s = f();
       var out = [s[0], s[1] === "\\n", s.raw.join("|"), s.length, Object.isFrozen(s), Object.isFrozen(s.raw),
         Array.isArray(s), JSON.stringify(Object.getOwnPropertyDescriptor(s, "raw"))].join();`,
    ],
    [
      "a cache keyed by the template object",
      `var seen = new Map(); function html(s) { if (!seen.has(s)) seen.set(s, seen.size); return seen.get(s); }
       var out = ""; for (var i = 0; i < 2; i++) out += html\`a\` + html\`b\`;`,
    ],
    [
      "each instance evaluates a field, each generator its body",
      `${TAG} class A { g = tag\`h\`; static s = tag\`q\`; } function* g() { yield tag\`y\${yield 3}\`; }
       var i = g(), j = g(); i.next(); j.next();
       var out = [new A().g === new A().g, A.s[0], i.next().value === j.next().value].join();`,
    ],
    [
      "the tag, then the template, then the substitutions",
      `function f() { var l = []; function T() { l.push("t"); return function () { l.push("c"); return l.join(); }; }
         return T()\`\${l.push("a")}\${l.push("b")}\`; } var out = f();`,
    ],
  ])("%s", { timeout: 120_000 }, (_name, source) => agreesWithNode(source, true, runnerOptions()));
});

describe("#9123 tags of any form", () => {
  it.each([
    [
      "members, with their object as this",
      `var o = { m(s, x) { return (this === o) + s[0] + x; } }, k = "m";
       function f() { return o.m\`q\${5}\` + o[k]\`r\${6}\` + (o.m)\`s\${7}\`; } var out = f();`,
    ],
    [
      "chains, new, arrows and String.raw",
      `function f() { var n = 0; function c() { n++; return c; } c\`a\`\`b\`\`c\`;
         function C(s) { return function () { this.v = s[0]; }; }
         return [n, new C\`hi\`().v, ((s, ...v) => s.raw.join("-") + v.join("+"))\`a\${1}b\${2}c\`, String.raw\`a\\n\${1}b\`]; }
       var out = f().join();`,
    ],
    [
      "super and private names",
      `class A { m(s) { return "A" + s[0] + this.x; } }
       class B extends A { x = 1; #p(s, v) { return s[0] + v + this.x; } m() { return super.m\`z\` + this.#p\`k\${2}\`; } }
       var out = new B().m();`,
    ],
    [
      "a name under a with, whose object is this",
      `${TAG} var o = { f(s) { return (this === o) + s[0]; } }, out; with (o) { out = f\`z\` + tag\`y\`; }`,
    ],
    [
      "a tag that is not callable throws a TypeError",
      `function f(g) { try { g\`x\`; } catch (e) { return e instanceof TypeError; } }
       var out = [f(), f(null), f({}), f(function () {})].join();`,
    ],
  ])("%s", { timeout: 120_000 }, (_name, source) => agreesWithNode(source, true, runnerOptions()));
});
