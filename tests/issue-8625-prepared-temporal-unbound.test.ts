// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8625 — `Temporal`, which no realm holds yet, is unbound on the Prepared path, whatever the lib declares:
// `typeof` answers "undefined", a read throws a ReferenceError, and a script `var` still binds it.
// node runs in a realm without `Temporal`, which later node versions hold.
import { afterEach, describe, expect, it, vi } from "vitest";
import { agreesWithNode, runnerOptions, scriptRealmOut } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

describe("#8625 — Temporal is unbound", () => {
  it.each([
    ["typeof", `var out = typeof Temporal;`],
    [
      "a guard in a function",
      `function f(x) { if (typeof Temporal !== "undefined" && x instanceof Temporal.Duration) return "d"; return "n"; }
       var out = f({});`,
    ],
    [
      "a read, in a function and at top level",
      `var out = "", f = function () { return Temporal.Now; };
       try { f(); } catch (e) { out += e instanceof ReferenceError; }
       try { new Temporal.PlainDate(1, 2, 3); } catch (e) { out += e instanceof ReferenceError; }`,
    ],
    [
      "a write through the global object before the read",
      `var g = globalThis; g["Tem" + "poral"] = 8; var out = typeof Temporal + Temporal;`,
    ],
    [
      "the enumeration of the global object",
      `var Temporal = 1; var out = ""; for (var k in this) if (k === "Temporal" || k === "out") out += k;`,
    ],
    ["a script var of the name", `var Temporal = 4; var out = typeof Temporal + Temporal;`],
  ])("answers as node for %s", async (_name, body) => {
    expect(scriptRealmOut("var out = typeof Temporal;")).toBe("undefined");
    await agreesWithNode(body, true, runnerOptions(), scriptRealmOut);
  });
});
