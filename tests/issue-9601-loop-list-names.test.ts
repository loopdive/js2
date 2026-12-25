// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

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
  ])("%s", async (_, source) => {
    await agreesWithNode(source, true, runnerOptions());
  });
});
