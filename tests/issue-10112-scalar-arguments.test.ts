// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { expected, runProgram } from "./helpers/prepared-program-answers.js";

const fold = `function fold() {
  let n = 0;
  for (let i=0; i<arguments.length; i++) n=10*n+(+arguments[i]);
  return n;
}`;

describe.each(["standalone", "linear"] as const)("private fixed argument reads on %s", (target) => {
  async function check(source: string, projected: boolean, prefer?: "compact") {
    const program = typedEntryProgram(source, [{ name: "run", arity: 0 }]);
    const { values, binary } = await runProgram(program, ["run"], { target, prefer, preserveNames: true });
    expect(values).toEqual([expected(source)]);
    expect(binary.includes("fold$args")).toBe(projected);
  }
  it("preserves argument evaluation order and leaves other arities intact", async () => {
    await check(
      fold +
        `export function run(){
      let i=0;
      return fold(++i,++i)*1000 + fold(4) + fold(1,2,3) + fold() + fold(4,3);
    }`,
      true,
    );
  });
  it("keeps dynamic bounds, explicit undefined and missing arguments", async () => {
    await check(
      `function fold(){
      let n=arguments.length;
      for(let i=-1; i<=arguments.length; i++) n=n*10+(arguments[i]===undefined ? 7:+arguments[i]);
      return n;
    }
    export function run(){return fold(2,undefined,5)}`,
      true,
    );
  });
  it("preserves nested calls and abrupt conversions", async () => {
    await check(
      fold +
        `export function run(){
      let log=0;
      const x={valueOf(){log=log*10+1;return fold(2,3)}};
      const y={valueOf(){log=log*10+2;throw new Error("stop")}};
      try { fold(x,y); } catch { log=log*10+3; }
      return 100*log + fold(4,5);
    }`,
      true,
    );
  });
  it("keeps the original frame when a call observes the arguments object", async () => {
    await check(
      `function fold(){
      const a=[arguments];
      let s=0;for(let i=0;i<arguments.length;i++)s+=Number(a[0][i]);
      return s;
    } export function run(){return fold(4,7)}`,
      false,
    );
  });
  it("(#10811) reads the arguments through another name", async () => {
    await check(
      `function fold(){
      const a=arguments;
      let s=0;for(let i=0;i<arguments.length;i++)s+=Number(a[i]);
      return s;
    } export function run(){return fold(4,7)}`,
      true,
    );
  });
  it("keeps the original calling convention in a compact build", async () => {
    await check(fold + "export function run(){return fold(1,2)}", false, "compact");
  });
});
