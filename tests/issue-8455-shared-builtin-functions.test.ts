// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8455 — the realm's built-in caller answers a built-in called through a value by that built-in's own shared
// function. The caller used to hold every algorithm in one body, which grew with the built-ins a program holds.
// The answers are checked against node in a fresh realm (tests/helpers/prepared-node-agreement.ts); the sharing is
// read from the emitted module.
import { describe, expect, it } from "vitest";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { compileAfterRpc, compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, preparedOptions, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;
const CALLER = "__realm_builtin_caller";
const SHARED = "__realm_builtin:";

/** A program that holds `builtins` as values and calls the first through one. */
const holding = (builtins: readonly string[]): string =>
  `var held = [${builtins.join(", ")}];
var out = String(held[0]([]));`;

async function emitted(source: string) {
  const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  const wat = result.wat!;
  const caller = watFunction(wat, CALLER);
  const shared = (names: readonly string[]) => names.filter((name) => name.startsWith(SHARED));
  return {
    functions: shared(watFunctionNames(wat)).sort(),
    called: shared(watCallTargets(wat, caller)),
    lines: caller.split("\n").length,
  };
}

describe("#8455 a built-in called through a value", () => {
  it.each([
    [
      "each built-in keeps its this, its arguments and its answer",
      `var fns = [Array.isArray, [].push, [].join, [].indexOf, [].slice, String.prototype.charAt, Math.max, Object.keys];
function through(i, self, a, b) { var f = fns[i]; return f.call(self, a, b); }
var list = [3, 1, 2];
var out = [through(0, null, list), through(1, list, 9, 8), through(2, list, "-"), through(3, list, 9),
  through(4, list, 1, 3).join(), through(5, "abc", 1), through(6, null, 4, 7), through(7, null, { x: 1, y: 2 }).join()].join("|");`,
    ],
    [
      "one conversion method shared by several wrappers",
      `var valueOf = [Number.prototype.valueOf, String.prototype.valueOf, Boolean.prototype.valueOf];
function te(f, v) { try { return String(f.call(v)); } catch (e) { return e instanceof TypeError ? "TE" : "other"; } }
var out = "";
for (var i = 0; i < 3; i++) out += te(valueOf[i], new Number(5)) + te(valueOf[i], "s") + te(valueOf[i], true) + te(valueOf[i], {});`,
    ],
    [
      "a constructor called without and with an argument, and a callback that calls back into a built-in",
      `var S = [String][0], N = [Number][0], map = [].map;
var out = "<" + S() + S(undefined) + N() + N("7") + ">" + map.call(["1", "2"], N).join() + map.call([1, 2], S).join("-");`,
    ],
  ])(
    "%s",
    async (_name, source) => {
      await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
    },
    SLOW,
  );

  it.each([
    { held: ["Object.keys", "[].push"], order: ["Array.prototype.push", "Object.keys"] },
    { held: ["Object.keys", "[].push", "Object"], order: ["Object", "Object.keys", "Array.prototype.push"] },
  ])(
    "prioritizes bare calls only with a named constructor among $held (#10691)",
    async ({ held, order }) => {
      const { called } = await emitted(holding(held));
      const names = order.map((id) => `${SHARED}%${id}%`);
      expect(called.filter((name) => names.includes(name))).toEqual(names);
    },
    SLOW,
  );

  it(
    "is answered by one shared function, and the caller holds no algorithm",
    async () => {
      const few = await emitted(holding(["Array.isArray"]));
      const many = await emitted(holding(["Array.isArray", "[].sort", "[].concat", "[].reduce", "[].lastIndexOf"]));
      expect(few.functions).toContain(`${SHARED}%Array.isArray%`);
      const added = many.functions.filter((name) => !few.functions.includes(name));
      expect(added).toEqual(
        ["Array.prototype.concat", "Array.prototype.lastIndexOf", "Array.prototype.reduce", "Array.prototype.sort"]
          // A method name read off a value may name the String method as well.
          .concat(["String.prototype.concat", "String.prototype.lastIndexOf"])
          .map((name) => `${SHARED}%${name}%`),
      );
      expect([...many.called].sort()).toEqual(added);
      // An identity test and a call per built-in; each of the six algorithms is longer.
      expect(many.lines - few.lines).toBeLessThan(40 * added.length);
    },
    SLOW,
  );

  it(
    "has a name that does not depend on what else the program holds",
    async () => {
      const sharedOf = (...wrappers: string[]) => {
        const methods = wrappers.map((name) => `${name}.prototype.valueOf`).join(", ");
        return emitted(`var out = "", held = [${methods}];\nout += held[0].call(${wrappers[0]}("1"));`);
      };
      const shared = (await sharedOf("Number")).functions;
      expect(shared).toContain(`${SHARED}wrapper.valueOf`);
      expect((await sharedOf("String", "Number")).functions).toEqual(shared);
      expect((await sharedOf("Number", "Boolean", "String")).functions).toEqual(shared);
    },
    SLOW,
  );

  it(
    "works in a module whose importing entry has no top-level code",
    async () => {
      const files = (expected: number) => ({
        "./entry.js": 'export { v } from "./lib.js";',
        "./lib.js": `var held = { m: Math.max };
function pick(o) { return o.m; }
var f = pick(held);
export var v = f(3, 9) === ${expected} ? 1 : 0;
if (v !== 1) throw new Error("other answer");`,
      });
      const run = async (expected: number) => {
        const result = await compileMultiAfterRpc(files(expected), "./entry.js", preparedOptions());
        expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
        return () => instantiatePreparedArtifact(result);
      };
      expect(await run(9)).not.toThrow();
      expect(await run(3)).toThrow();
    },
    SLOW,
  );
});
