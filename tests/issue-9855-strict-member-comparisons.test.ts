// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { prototypesArePristine } from "../src/ir/realm/pristine-prototypes.js";
import { ts } from "../src/ts-api.js";
import { expected, runProgram } from "./helpers/prepared-program-answers.js";

describe.each(["String", "Array"] as const)("#9855 computed reads and %s.prototype", (intrinsic) => {
  function pristine(body: string) {
    const file = ts.createSourceFile("input.js", body, ts.ScriptTarget.Latest, true);
    return prototypesArePristine(intrinsic, [file], () => false);
  }

  it.each([
    "if (obj[key] === undefined) obj[key] = value;",
    "consume(null !== ((obj[key])));",
    "const both = a[k] === b[j];",
    "const optional = x?.[k] !== 0;",
  ])("consumes only the comparison in %s", (source) => expect(pristine(source)).toBe(true));

  it.each([
    "obj[key] == 0;",
    "false != obj[key];",
    "obj[key]() === undefined;",
    "obj[key].field !== undefined;",
    "obj[other[key]] === null;",
    "let alias; (alias = obj[key]) === null;",
    "const { [key]: escaped } = obj; escaped === null;",
    "a[key] === use(b[key]);",
    "obj[key] === undefined; obj[key].method = replacement;",
    "obj[key] === undefined; " + intrinsic + ".prototype.changed = true;",
  ])("keeps the general path for %s", (source) => expect(pristine(source)).toBe(false));
});

const cases = {
  "evaluates a key, getter and right operand once in order": `
    let trace = 0;
    function next(n) { trace = trace * 10 + n; return "x"; }
    const obj = { get x() { next(2); return "x"; } };
    const same = obj[next(1)] === next(3);
    return trace + (same ? "ab".charCodeAt(1) : 0);`,
  "observes an array method replaced by the other operand": `
    function replace() { Array.prototype.push = function () { return 73; }; }
    const a = [], key = "x".slice(0);
    return a[key] === replace() ? a.push(1) : 0;`,
  "keeps a throwing getter ahead of the other operand": `
    let calls = 0;
    const obj = { get x() { throw 12; } };
    try { obj["x".slice(0)] !== ++calls; } catch (e) { return calls + e; }
    return -1;`,
  "sees a method replaced in a getter": `
    const obj = { get x() { String.prototype.charCodeAt = function () { return 73; }; return 1; } };
    const key = "x".slice(0);
    return obj[key] === 1 ? "ab".charCodeAt(1) : 0;`,
  "keeps a constructor read inside another call": `
    function change(C) { C.prototype.charCodeAt = function () { return 17; }; }
    const key = "constr" + "uctor";
    return change("a"[key]) === undefined ? "ab".charCodeAt(1) : 0;`,
};

describe.each(["standalone", "linear"] as const)("#9855 strict comparisons on %s", (target) => {
  it.each([false, true])(
    "guards charCodeAt only when replaced=%s",
    async (replaced) => {
      const source = `export function run(){
      ${replaced ? "String.prototype.charCodeAt = function () { return 42; };" : ""}
      var obj = {}, key = "missing".slice(1);
      return obj[key] === undefined ? "ab".charCodeAt(1) : 0;
    }`;
      const { values, binary } = await runProgram(typedEntryProgram(source, [{ name: "run", arity: 0 }]), ["run"], {
        target,
        preserveNames: true,
      });
      expect(values).toEqual([expected(source)]);
      expect(binary.includes("js.object.try-read-string-prototype-data")).toBe(replaced);
    },
    60000,
  );

  it.each(Object.entries(cases))(
    "%s",
    async (_, body) => {
      const source = `export function run(){${body}}`;
      const { values } = await runProgram(typedEntryProgram(source, [{ name: "run", arity: 0 }]), ["run"], { target });
      expect(values).toEqual([expected(source)]);
    },
    60000,
  );
});
