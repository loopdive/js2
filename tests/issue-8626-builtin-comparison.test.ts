// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8626 — `===` with a built-in on the right is a comparison of references, whatever is on the left. It used to be one
// only where the left side came from a property read, so each step of the realm's built-in caller ran the general `===`.
import { expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

const SLOW = 300_000;

it(
  "answers as node for every kind of value on the left",
  async () =>
    agreesWithNode(
      `function same(v) { return v === Array.isArray ? "1" : "0"; }
var held = { f: Array.isArray, g: Object.keys }, values = [undefined, null, 0, 1.5, "isArray", true, Symbol("s"), {}, [],
  function () {}, held.g, held.f, Array.isArray];
var out = "";
for (var i = 0; i < values.length; i++) out += same(values[i]);
out += held.f([]) + held.g({ a: 1 }).join();`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  SLOW,
);

it(
  "the caller of built-ins runs no general comparison",
  async () => {
    const source = "var held = [Array.isArray, Object.keys, Math.max]; var out = String(held[0]([]));";
    const { wat, errors } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
    expect(errors.filter((error) => error.severity !== "warning")).toEqual([]);
    const targets = watCallTargets(wat!, watFunction(wat!, "__realm_builtin_caller"));
    expect(targets).toContain("__same_read_builtin");
    expect(targets).not.toContain("__js_strict_eq");
  },
  SLOW,
);
