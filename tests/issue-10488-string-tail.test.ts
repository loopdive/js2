// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { checkAppendLimit } from "./helpers/append-limit.js";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { expected, runProgram } from "./helpers/prepared-program-answers.js";
import { render, join } from "./helpers/nested-builders.js";

const basic = 'join("prefix", {a:1, "🌐": i%2})';
const last = "s.charCodeAt(s.length-1)";
const loop = (call = basic, read = last) => `
 let sum=0;
 for(let i=0;i<8;i++){
   const s=${call};
   sum+=${read};
 }
 return sum;`;

describe.each(["standalone", "linear"] as const)("last piece on %s", (target) => {
  async function check(body: string, projected: boolean, helpers = render + join, prefer?: "compact") {
    const source = helpers + "export function run(){" + body + "}";
    const program = typedEntryProgram(source, [{ name: "run", arity: 0 }]);
    const { values, binary } = await runProgram(program, ["run"], { target, prefer, preserveNames: true });
    expect(values).toEqual([expected(source)]);
    expect(binary.includes("join$tail")).toBe(projected);
  }
  it("raises RangeError at the original append even with a short final piece", async () => {
    await checkAppendLimit(target, "tail");
  }, 60000);
  it("reads a low surrogate or a BMP key", () => check(loop(), true), 60000);
  it(
    "keeps the previous piece after an empty append",
    () =>
      check(
        loop('join("prefix",i%2?"\\ud800":"\\u0000")'),
        true,
        render + join.replace("return text;", 'text += ""; return text;'),
      ),
    60000,
  );
  it(
    "keeps NaN for an empty result",
    () => check(loop('join(false,i%2?"a":"")', "Number.isNaN(" + last + ") ? 1 : 0"), true),
    60000,
  );
  it(
    "preserves a full use and a length-only call elsewhere",
    () => check(loop(basic, last + ' + join("abc","def").length + (join("a","b")==="a / b"?3:7)'), true),
    60000,
  );
  it(
    "performs earlier getters exactly once",
    () => check("let hits=0;" + loop('join({get x(){hits++;return 1}},["b",i])', last + "+hits"), true),
    60000,
  );
  it("declines an extra use of the length", () => check(loop(basic, last + "+s.length"), false), 60000);
  it("declines a different offset", () => check(loop(basic, "s.charCodeAt(s.length-2)"), false), 60000);
  it(
    "declines another observation of the text",
    () => check(loop(basic, last + '+(s==="prefix / a"?2:1)'), false),
    60000,
  );
  it(
    "declines an exposed accumulator",
    () =>
      check(
        loop(basic, last + "+seen.length"),
        false,
        'let seen="";' + render + join.replace("text += piece", "seen=text,text += piece"),
      ),
    60000,
  );
  it("keeps the original call for compact output", () => check(loop(), false, render + join, "compact"), 60000);
});
