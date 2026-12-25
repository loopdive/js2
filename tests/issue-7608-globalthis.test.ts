// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7608 — `globalThis` as a value through the strict Prepared entry: the realm's global object, the value #7609 A1
// gives script-level `this`. Its identity, `typeof` and truthiness answer as node's in a fresh realm. (#8414) A read of
// a property it lacks answers undefined, (#9345) of a built-in no source writes the built-in; of any other it has
// without storing it, the read ends at the run-time abort. A
// source that binds or writes the name keeps its binding. Each agreement also runs with a wrong answer, which must
// throw.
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

  it.each([
    ["a name", "globalThis.x"],
    ["a computed key", "globalThis['x' + 'y']"],
  ])(
    "answers undefined for %s the global object lacks",
    (_label, read) => agreesWithNode(`var out = String(${read});`, true, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it(
    "ends the read of a function declaration that no source names beside the object (#8897) at the run-time abort",
    () =>
      abortsAtRunTime(
        "function f() {} function read(g) { return g.f; } var v = read(globalThis);",
        runnerOptions(),
        undefined,
        (body) => runInNewContext(body, {}),
      ),
    SLOW,
  );

  it(
    "answers a built-in no source writes there",
    () => agreesWithNode("var out = String(globalThis.Array === Array);", true, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it(
    "twin of the reads: the same read route answers on an ordinary object",
    () => agreesWithNode("var g = { x: 'k' }; var v = g.x; var out = String(v);", true, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it(
    "makes the realm hold the global object when only globalThis names it (its toString tag aborts, as this's)",
    () =>
      abortsAtRunTime(
        "var t = Object.prototype.toString.call(globalThis);",
        runnerOptions(),
        "Object.prototype.toString of the global object",
        (body) => runInNewContext(body, {}),
      ),
    SLOW,
  );

  it(
    "(#7672) a script var without an initializer keeps the global object's own property (§16.1.7)",
    () =>
      agreesWithNode(
        "var globalThis; var out = typeof globalThis + (globalThis === this);",
        true,
        runnerOptions(),
        freshRealmOut,
      ),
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

  it.each([
    "globalThis.x = 1; var out = 'w';",
    "globalThis.x = 1; var out = String(globalThis.x) + ('x' in globalThis);",
    "globalThis.f = function () { return 2; }; var out = String(globalThis.f());",
  ])(
    "(#9014) stores a member through it: %s",
    (source) => agreesWithNode(source, true, runnerOptions(), freshRealmOut),
    SLOW,
  );
});
