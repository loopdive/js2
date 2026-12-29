// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10474) Only initial edits of an unobserved, ordinary literal can disappear. */
import { describe, expect, it } from "vitest";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { runProgram } from "./helpers/prepared-program-answers.js";
import { BACKENDS } from "./helpers/neutral-programs.js";
import {
  buildNumberProgram,
  expectedNumber,
  expectSameNumber,
  numberProgramSource,
} from "./helpers/number-programs.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

const replace = numberProgramSource([
  "",
  `
  const seed=started; const a={red:seed, green:0, blue:true, black:0};
  delete a.black; a.white=3;
  let sum=0;
  for(let i=0;i<19;i++){ a.green=i&1; sum+=a.red+a.green+a.white; }
  return sum;`,
]);

const examples = {
  "duplicates and absent keys": `
    const a={x:1,y:2,x:3}; delete a.x; a.w=4; delete a.w;
    return +(delete a.z) + 10*("x" in a) + 100*("w" in a) + a.y;`,
  "observation before deletion": `
    const a={x:1,y:2}; const first=a.x; delete a.x; return first+10*("x" in a);`,
  "receiver escapes": `
    function publish(a){ a.z=a.x; } const a={x:3}; publish(a); delete a.x; return a.z;`,
  "computed side effects and getter": `
    let calls=0; const a={get x(){calls++;return 1},y:7}; delete a[(calls++,"x")]; return calls+10*("x" in a);`,
  "setter inherited from the root": `
    let value=0; Object.defineProperty(Object.prototype, "y",{set(v){value=v}});
    const a={x:1}; delete a.x; a.y=7; return value+10*Object.hasOwn(a,"y");`,
  "the prototype setter": `
    const parent={p:7}; const a={x:1}; delete a.x; a.__proto__=parent; return a.p+10*Object.hasOwn(a,"__proto__");`,
  "non-configurable field": `
    const a={x:1}; Object.freeze(a); try {delete a.x;}catch(e){return a.x;} return -1;`,
};
describe.each(BACKENDS)("literal edits on %s", (backend) => {
  for (const [name, body] of Object.entries(examples)) it(name, () => expectSameNumber(["", body], backend));

  it("puts a re-added key last and preserves the successful delete result", async () => {
    const source = numberProgramSource([
      "",
      `
      const a={x:1,y:2,z:3}; const ok=delete a.x; a.x=4;
      let n=+ok; for(const k in a) n=n*10+(k==="x"?4:k==="y"?2:3); return n;`,
    ]);
    const result = await buildNumberProgram(source, backend, false, { emitWat: true });
    expect(result.value).toBe(expectedNumber(source));
    const calls = watCallTargets(result.wat!, watFunction(result.wat!, "body"));
    expect(calls.filter((name) => name.includes("dyn_delete") || name.endsWith("js.object.delete"))).toEqual([]);
  });

  it("scalarizes the resulting record", async () => {
    const result = await buildNumberProgram(replace, backend, false, { emitWat: true });
    expect(result.value).toBe(expectedNumber(replace));
    const wat = result.wat!,
      body = watFunction(wat, "body");
    if (backend === "wasmgc") expect(body).toContain("slot_green");
    const calls = watCallTargets(wat, body);
    expect(calls.filter((name) => /js\.object\.(delete|create-default)$/.test(name))).toEqual([]);
  });

  it("keeps the normal path when every optimization misses", async () => {
    const entry = typedEntryProgram(replace, [{ name: "run", arity: 0 }]);
    const target = backend === "wasmgc" ? "standalone" : "linear";
    const result = await runProgram(entry, ["run"], { target, forcedMisses: { every: 1, first: 0 } });
    expect(result.values).toEqual([expectedNumber(replace)]);
  });
});
