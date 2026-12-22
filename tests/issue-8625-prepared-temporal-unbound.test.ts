// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8625 — `Temporal`, which no realm holds yet, is unbound on the Prepared path, whatever the lib declares:
// `typeof` answers "undefined", a read throws a ReferenceError, and a script `var` still binds it.
// node runs in a realm without `Temporal`, which later node versions hold.
import { afterEach, describe, expect, it, vi } from "vitest";
import { agreesWithNode, nodeOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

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
    ["a script var of the name", `var Temporal = 4; var out = typeof Temporal + Temporal;`],
  ])("answers as node for %s", async (_name, body) => {
    expect(nodeOut("var out = typeof Temporal;")).toBe("undefined");
    await agreesWithNode(body, true, runnerOptions());
  });
});
