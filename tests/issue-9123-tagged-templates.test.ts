// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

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
      `function tag(s) { return s; } var o = { f(s) { return (this === o) + s[0]; } }, out; with (o) { out = f\`z\` + tag\`y\`; }`,
    ],
    [
      "a generator's body and the descriptor of raw",
      `function id(s) { return s; } function* g() { yield id\`y\${yield 3}\`; } var i = g(), j = g(); i.next(); j.next();
       var s = i.next().value; var out = (s === j.next().value) + JSON.stringify(Object.getOwnPropertyDescriptor(s, "raw"));`,
    ],
    [
      "a tag that is not callable throws a TypeError",
      `function f(g) { try { g\`x\`; } catch (e) { return e instanceof TypeError; } }
       var out = [f(), f(null), f({}), f(function () {})].join();`,
    ],
    [
      "a text of Function (#9742)",
      `function id(s) { return s; } var f = new Function('t', 'return t\`x\`'), out = f(id)[0] + (f(id) === f(id));`,
    ],
  ])("%s", { timeout: 120_000 }, (_name, source) => agreesWithNode(source, true, runnerOptions()));
});
