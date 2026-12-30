// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../../src/benchmarks/prepared-compile.js";

/** A private builder must still throw before the next iteration. */
export async function checkAppendLimit(target: "linear" | "standalone", demand: "length" | "tail") {
  const reset = demand === "tail";
  const consumer = reset
    ? `let answer=0;
     for(let j=0;j<2;j++){
       const t=longText(part,part.slice(24));
       answer+=t.charCodeAt(t.length-1);
     }
     return answer;`
    : "return longText(part,part.slice(24)).length;";
  // After an optional reset, exactly 8191 full pieces and one shortened by 24 fit.
  const source = `let seen=0;
      function longText(){
        var text="";
        for(var i=${reset ? -1 : 0};i<8194;i++){
          ${reset ? 'if (i===0) text="";' : ""}
          seen++;
          text+=arguments[i<8191 ? 0 : 1];
        }
        return text;
      }
      export function run(){
        const part="a".repeat(65536);
        try { ${consumer} }
        catch(e) { return e instanceof RangeError ? seen : -seen; }
      }`;
  const program = typedEntryProgram(source, [{ name: "run", arity: 0 }]);
  const result = await compilePreparedBenchmark(program, { target, preserveNames: true });
  if (!result.ok) throw new Error(result.error);
  // Never build a half-billion-unit string if specialization failed.
  expect(Buffer.from(result.binary).includes("longText$" + demand)).toBe(true);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource));
  (exports.__module_init as (() => void) | undefined)?.();
  expect((exports.run as () => number)()).toBe(reset ? 8194 : 8193);
}
