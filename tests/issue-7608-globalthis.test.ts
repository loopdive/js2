// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7608 — `globalThis` as a value through the strict Prepared entry: the realm's global object, the value #7609 A1
// gives script-level `this`. Its identity, `typeof` and truthiness answer as node's in a fresh realm; it is sealed, so
// a read of its properties ends at the run-time abort. A source that binds or writes the name keeps its binding. Each
// agreement also runs with a wrong answer, which must throw.
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  refusal,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;
const IDENTITY =
  "var g = globalThis; function f(){ return globalThis; } function id(v){ return v; } var o = { k: globalThis };" +
  " var h = function(){ return o.k === globalThis; }; var out = typeof globalThis + (g === this ? 'a' : '-')" +
  " + (f() === this ? 'b' : '-') + (id(globalThis) === g ? 'c' : '-') + (h() ? 'd' : '-')" +
  " + (globalThis ? 'e' : '-') + (globalThis !== undefined ? 'f' : '-') + (globalThis === o ? '-' : 'g');";

describe("#7608 — globalThis is the global object", () => {
  it.each([
    ["a sloppy script", IDENTITY],
    ["a strict script", `'use strict'; ${IDENTITY}`],
  ])(
    "%s: identity with this (also through a var, a function result, a parameter, an object field and a closure), typeof, truthiness",
    (_label, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it(
    "keeps a source binding of the name",
    () => agreesWithNode("var globalThis = 1; var out = typeof globalThis;", true, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it(
    "ends a property read through it at the run-time abort (sealed, as this)",
    () => abortsAtRunTime("var v = globalThis.x;", runnerOptions(), undefined, (body) => runInNewContext(body, {})),
    SLOW,
  );

  it(
    "refuses a write of the name by name",
    async () =>
      expect(await refusal("globalThis = 1; var out = 'w';", runnerOptions())).toContain(
        'assignment to undeclared identifier "globalThis"',
      ),
    SLOW,
  );
});
