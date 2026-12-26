// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

describe("#9601 a loop whose list binds the head's name itself", () => {
  it.each([
    ["a parameter", `var out = ""; for (const k of ["a", "b"].map((k) => k + "!")) out += k;`],
    ["a parameter that is written", `var out = ""; for (let x of [1, 2].map((x) => { x *= 2; return x; })) out += x;`],
    [
      "a parameter's pattern",
      `var out = ""; for (const [a, b] of [[1, 2]].map(([a, b]) => [b, a])) out += a + "," + b;`,
    ],
    ["a local variable", `var out = ""; for (const k of (() => { const k = ["a"]; return k; })()) out += k;`],
    ["for-in", `var out = ""; for (const k in ((k) => ({ [k]: 1 }))("q")) out += k;`],
    [
      "a name around the loop stays its own",
      `var out = ""; { const k = "z"; for (const k of ["a"].map((k) => k + "!")) out += k; out += k; }`,
    ],
    [
      "a closure of the list keeps its own value",
      `var out = "", read; for (const a of [1].map((a) => { read = () => a; return a + 1; })) out += a + "," + read();`,
    ],
    [
      "beside a parameter, a read of the head's name throws",
      `var out = ""; try { for (const a of [() => a, (a) => a].filter((f) => f())) out += "read"; } catch (e) { out = e.name; }`,
    ],
    [
      "beside a block, a catch and a loop that bind the name, a read of the head's name throws",
      `var out = ""; try { for (const a of [() => { { let a = 1; out += a; } try { throw 2; } catch (a) { out += a; }
        for (const a of [3]) out += a; return a; }].filter((f) => f())) out += "read"; } catch (e) { out += e.name; }`,
    ],
    ["a shorthand property", `var out = ""; for (const k of ["a"].map((k) => ({ k }))) out += k.k;`],
    [
      "names of a class and a function expression",
      `var out = ""; for (const f of [class f { static n = typeof f; }.n, (function f() { return typeof f; })()]) out += f;`,
    ],
    [
      "a generator's parameter",
      `var out = ""; for (const x of (function* (x) { yield x; yield x + 1; })(1)) out += x;`,
    ],
    [
      "a list that evaluates code",
      `var out = ""; for (const k of ((k) => { eval("k = 5"); return [k]; })(1)) out += k;`,
    ],
    [
      "a var that a function in a block makes, where the head has another name",
      `var out = ""; for (const x of [3].map((x) => x + (function () { { function f() { return 1; } } return f(); })())) out += x;`,
    ],
  ])("%s", async (_, source) => {
    await agreesWithNode(source, true, runnerOptions());
  });

  it.each([
    [
      "a var that a function in a block makes of the head's name",
      `for (const f of [3].map((f) => f + 1).filter(function () { { function f() { return true; } } return f(); }));`,
      "uses the name its head declares",
    ],
    [
      "a write of the head's name beside a parameter",
      `for (let k of ((k) => [k])((k = 9)));`,
      `assignment to undeclared identifier "k"`,
    ],
  ])("refuses %s", async (_, source, reason) => {
    expect(await refusal(source, runnerOptions())).toContain(reason);
  });
});
