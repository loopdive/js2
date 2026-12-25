// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9170 — `super[k]` with a computed key asks what the realm left out, as `o[k]` does.
import { describe, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;

describe("#9170 super[k]", () => {
  it.each([
    [
      "reads, writes and calls by keys of every kind",
      `class A { a(x) { return this.v + x; } }
       class B extends A { constructor() { super(); this.v = 3; } get(k) { return super[k]; } call(k) { return super[k](4); } put(k, v) { super[k] = v; } }
       var b = new B(); b.put("q" + 1, 7); b.put(3, 4);
       var out = [b.get("isBuf" + "fer"), b.call("a"), b.q1, b[3], b.get(Symbol("u")), b.get(5), b.get("toStr" + "ing") === Object.prototype.toString].map(String).join();`,
    ],
    [
      "setters, a strict failure, one key conversion and a null prototype",
      `var n = 0, k = { toString: function () { n++; return "c"; } };
       var o = { __proto__: { set a(v) { this.z = v * 2; }, get b() { return 1; } }, s(k) { "use strict"; super[k] = 4; return this.z; }, c(k) { return (super[k] += 1); } };
       function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
       var bare = { __proto__: null, g(k) { return super[k]; } };
       var out = [t(() => o.s("a")), t(() => o.s("b")), t(() => o.c(k)), n, "c" in o, t(() => bare.g("a")), n].join();`,
    ],
    [
      "a literal key names its member",
      `class X extends Error { static g() { return typeof super["bind"] + typeof super[\`call\`] + typeof super.nope; } } var out = X.g();`,
    ],
  ])("%s agrees with node", async (_label, source) => agreesWithNode(source), SLOW);

  it.each([
    ["Error", "bind"],
    ["(class {})", "call"],
    ["Map", "groupBy"],
  ])(
    "a member of %s that the realm left out ends the program: %s",
    async (parent, key) => {
      const [head, tail] = [key.slice(0, 2), key.slice(2)];
      await abortsAtRunTime(
        `class X extends ${parent} { static g(k) { return typeof super[k]; } } var out = X.g("${head}" + "${tail}");`,
        runnerOptions(),
      );
    },
    SLOW,
  );
});
