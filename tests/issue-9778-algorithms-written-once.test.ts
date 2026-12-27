// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9778 — a program writes the realm's built-in caller, the start of an async function and the close of a default
// iterator once. The answers are checked against node in a fresh realm; the sharing is read from the emitted module.
import { describe, expect, it } from "vitest";
import { REALM_BUILTIN_CALLER_NAME } from "../src/ir/program/dynamic-realm-calls.js";
import { compileAfterRpc, compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

describe("#9778 algorithms written once", () => {
  it.each([
    [
      "async functions up to their first await, and one that throws before it",
      `var log = [];
async function one(v) { log.push("one" + v); await null; log.push("late"); }
async function two() { log.push("two"); throw new RangeError("two"); }
var three = async (o) => { log.push("three"); return o.missing.deep; };
var made = [one(1), two(), three({})];
made.forEach(function (p) { p.catch(function () {}); });
var out = log.join() + made.every(function (p) { return p instanceof Promise; });`,
    ],
    [
      "the close of an iterator: a break, a throw, a pattern that stops early, and a return that is no object",
      `var log = [];
function made(back) { return { [Symbol.iterator]() { return { next() { return { value: 1, done: false }; }, return() { log.push("closed"); return back; } }; } }; }
function* gen() { try { yield 1; yield 2; } finally { log.push("finally"); } }
function first(o) { for (var v of o) break; return v; }
function thrown(o) { for (var v of o) throw new RangeError("body"); }
function pattern(o) { var [a] = o; return a; }
function tried(f, o) { try { return String(f(o)); } catch (e) { return e.name; } }
var out = [first, thrown, pattern].map(function (f) {
  return [made({}), made(1), gen(), [1, 2], "ab", new Set([1, 2]), new Map([[1, 2]]), null].map(function (o) { return tried(f, o); }).join();
}).join("|") + log.join();`,
    ],
  ])("%s", (_, source) => agreesWithNode(source, true, runnerOptions(), freshRealmOut), SLOW);

  it(
    "starts every async function by one shared function",
    async () => {
      const source = `async function one(v) { return v; }\nasync function two(v) { await v; return v; }\nvar out = String(one(1)) + two(2);`;
      const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      const starts = ["one", "two"].map((name) =>
        watCallTargets(result.wat!, watFunction(result.wat!, name)).filter((target) =>
          target.startsWith("__start_coroutine"),
        ),
      );
      expect(starts[0]).toHaveLength(1);
      expect(starts[1]).toEqual(starts[0]);
    },
    SLOW,
  );

  it(
    "shares the close of a default iterator",
    async () => {
      const loop = (name: string) => `function ${name}(o) { for (var v of o) break; return v; }`;
      // A program that names no iterator method never closes the iterator of an array (#9598).
      const named = `function own(o, step) { o[Symbol.iterator] = step; }`;
      const source = `${named}\n${loop("first")}\n${loop("second")}\nvar out = first([1]) + second(new Set([2])) + first("a");`;
      const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      expect(watFunctionNames(result.wat!).filter((name) => name.startsWith("__iterator_close_default"))).toHaveLength(
        1,
      );
    },
    SLOW,
  );

  it(
    "keeps one built-in caller, however many modules there are",
    async () => {
      const files = {
        "a.js": `export let a = [3].map((v) => v + 1)[0];\na += 1;`,
        "b.js": `export const b = [];\nb.push(String("b"));`,
        "main.js": `import { a } from "./a.js";\nimport { b } from "./b.js";\nexport const run = (f) => f(a) + b[0];\nrun(Number);`,
      };
      const result = await compileMultiAfterRpc(files, "main.js", {
        ...runnerOptions(),
        emitWat: true,
        optimize: false,
      });
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      const callers = watFunctionNames(result.wat!).filter((name) => name.startsWith(REALM_BUILTIN_CALLER_NAME));
      expect(callers).toHaveLength(1);
    },
    SLOW,
  );
});
