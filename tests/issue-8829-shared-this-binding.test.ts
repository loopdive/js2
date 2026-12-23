// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8829 — a sloppy function that reads `this` tests once for an ordinary object; every other receiver is the program's
// one shared function's. The bindings are checked against node, the sharing is read from the emitted module.
import { describe, expect, it } from "vitest";
import { requiredPreparedAbortSites } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  preparedOptions,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;
const SHARED = "__bind_this";
const NO_WRAPPER = "a sloppy-mode this primitive has no wrapper";

async function emitted(source: string) {
  const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  return { wat: result.wat!, sites: requiredPreparedAbortSites(result)! };
}

const RECEIVER = `var global = this;
function self() { return this; }
function kind() { return typeof this; }
function twice() { return this === this; }`;

describe("#8829 `this` of a sloppy function", () => {
  it.each([
    [
      "an object, an array, an error, a wrapper and the arguments object bind as they are",
      `${RECEIVER}
var each = [{ k: 1 }, [1, 2], new Error("e"), new Number(4), (function () { return arguments; })(1)];
var out = "";
for (var i = 0; i < each.length; i++) out += (self.call(each[i]) === each[i]) + kind.call(each[i]) + ";";`,
    ],
    [
      "a function binds as it is",
      `${RECEIVER}
self.own = self;
var out = [self.own() === self, self.call(kind) === kind, kind.call(self)].join("|");`,
    ],
    [
      "a primitive binds a new wrapper object at every call, the same one throughout the call",
      `${RECEIVER}
var each = [1, NaN, "text", "", true, false];
var out = "";
for (var i = 0; i < each.length; i++)
  out += [kind.call(each[i]), self.call(each[i]) === self.call(each[i]), twice.call(each[i]),
    String(self.call(each[i])), self.call(each[i]) === each[i]].join() + ";";`,
    ],
    [
      "undefined, null and no receiver bind the global object",
      `${RECEIVER}
var held = self;
var out = [self.call(undefined) === global, self.call(null) === global, held() === global, self() === global,
  self.apply() === global].join("|");`,
    ],
    [
      "strict code binds every receiver as it is",
      `function strict() { "use strict"; return this; }
var o = {};
var out = [strict.call(1) === 1, strict.call("s") === "s", strict.call(undefined) === undefined,
  strict.call(null) === null, strict.call(o) === o, strict.call(strict) === strict].join("|");`,
    ],
    [
      "a proxy binds as it is, with its traps",
      `${RECEIVER}
var p = new Proxy({ k: 1, self: self }, { get: function (t, k) { return k === "k" ? 7 : t[k]; } });
function read() { return this.k; }
var out = [p.self() === p, self.call(p) === p, read.call(p), kind.call(p)].join("|");`,
    ],
    [
      "a getter, a setter, a constructor and an arrow inside a function",
      `var log = "";
var o = { get g() { return this === o; }, set s(v) { log += (this === o) + v; } };
function C(k) { this.k = k; this.read = () => this.k; }
o.s = 1;
var out = [o.g, log, new C(5).read(), new C(6).read.call({ k: 1 })].join("|");`,
    ],
  ])("%s", async (_, source) => agreesWithNode(source, freshRealmOut(source)), SLOW);

  it(
    "is shared by every sloppy function of the program, and strict code has none",
    async () => {
      const { wat } = await emitted(`var o = {
  a: function () { return this; },
  b: function () { return this; },
  c: function () { "use strict"; return this; } };
if (o.a() !== o || o.b() !== o || o.c() !== o) throw 1;`);
      expect(watFunctionNames(wat).filter((name) => name === SHARED)).toEqual([SHARED]);
      expect(watCallTargets(wat, wat).filter((name) => name === SHARED)).toHaveLength(2);
      const targets = watCallTargets(wat, watFunction(wat, SHARED));
      expect(targets.some((name) => name.endsWith("js.object.create-wrapper"))).toBe(true);
    },
    SLOW,
  );

  it.each([
    ["a BigInt", `var out = "" + self.call(1n);`],
    ["a Symbol", `var out = typeof self.call(Symbol("s"));`],
  ])(
    "%s has no wrapper object: the run-time abort, one site for the program",
    async (_, call) => {
      const source = `${RECEIVER}\n${call}`;
      await abortsAtRunTime(source, runnerOptions(), NO_WRAPPER, freshRealmOut);
      const { sites } = await emitted(source);
      expect(sites.filter(({ detail }) => detail === NO_WRAPPER)).toHaveLength(1);
    },
    SLOW,
  );

  it(
    "is written in place in a program without an initializer, which has no shared function",
    async () => {
      const result = await compileAfterRpc(
        `export function run(): number {
  var kind = function () { return typeof this; };
  var o: any = { kind: kind };
  return (o.kind() === "object" ? 1 : 0) + (kind() === "object" ? 2 : 0);
}`,
        { ...preparedOptions(), fileName: "test.ts", inferModuleStrictArguments: false, emitWat: true },
      );
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      expect(watFunctionNames(result.wat!)).not.toContain(SHARED);
      const { run } = instantiatePreparedArtifact(result).instance.exports;
      expect((run as () => number)()).toBe(3);
    },
    SLOW,
  );
});
