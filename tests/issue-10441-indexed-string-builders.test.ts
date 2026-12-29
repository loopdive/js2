// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { finalIr } from "../scripts/annotate-ir.mts";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { functionContents } from "../src/ir/analysis/function-contents.js";
import { withForcedMisses } from "../src/shared/contracts/forced-misses.js";
import { expected, runProgram } from "./helpers/prepared-program-answers.js";

const loop = `let word="";
for(var i=0;i<8;i++) word += "abcde"[(i+seed)%5];`;
const cases = {
  units: `const seed=3; ${loop} return i+word.length+word.charCodeAt(2)+word.charCodeAt(7);`,
  unicode: `let n=0;
    for(let k=0;k<6;k++){
      let word="";
      for(let j=0;j<17;j++)word+="A🐦Bβ!"[(k+j+2)%5];
      for(let j=0;j<word.length;j++)n=(n*31+word.charCodeAt(j))|0;
    }
    return n;`,
  negatives: `let hits=0;
    Object.defineProperty(String.prototype,"-1",{get(){hits++;return "xy";}});
    const seed=-1; ${loop} return hits*100+word.length;`,
  fractions: `const seed=0.25; ${loop} return word.length;`,
  overflow: `const seed=2**53; ${loop} return word.charCodeAt(1)+word.charCodeAt(3);`,
  sideEffects: `let seed=0; ${loop.replace("i+seed", "i+seed++")} return word.charCodeAt(1)+seed;`,
  prefix: `const seed=2; ${loop.replace('word=""', 'word="before"')} return word.length;`,
  twice: `const seed=1; ${loop.replace("i+seed", "i+i+seed")} return word.charCodeAt(2);`,
  missing: `const seed=3; ${loop.replace("%5", "%6")} return word.length;`,
};
const names = Object.keys(cases);
const source = Object.entries(cases)
  .map(([name, body]) => `export function ${name}(){${body}}`)
  .join("\n");
const program = typedEntryProgram(
  source,
  names.map((name) => ({ name, arity: 0 })),
);
const answers = names.map((name) => expected(source, name));
const miss = { every: 1, first: 0 };
describe.each(["standalone", "linear"] as const)("#10441 indexed string builders on %s", (target) => {
  const body = `const seed=+n; ${loop}
    let sum=word.length;
    for(let k=0;k<word.length;k++)sum=(sum*31+word.charCodeAt(k))|0;
    return sum;`;
  const code = `export function run(n){${body}}`;
  it("materializes just enough literal for the last start position", () => {
    function prepared() {
      const { ir } = finalIr("words.js", code, target === "linear" ? "linear" : "wasmgc");
      return ir.functions.some((fn) =>
        functionContents(fn)
          .ofKind("string.const")
          .some((i) => i.value === "abcdeabcdeab"),
      );
    }
    expect(prepared()).toBe(true);
    expect(withForcedMisses(miss, prepared)).toBe(false);
  });
  it("can switch from slicing to ordinary properties and back on successive calls", async () => {
    const result = await compilePreparedBenchmark(typedEntryProgram(code, [{ name: "run", arity: 1 }]), { target });
    if (!result.ok) throw new Error(result.error);
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
    (instance.exports.__module_init as (() => void) | undefined)?.();
    const run = instance.exports.run as (n: number) => number;
    const js = new Function("n", body);
    for (const n of [4, -1, 0, 0.5, 1, NaN, -0, Infinity, 2 ** 27 - 1, 2 ** 27, 2 ** 53, 3]) expect(run(n)).toBe(js(n));
  }, 60000);
  it.each([false, true])(
    "matches Node with forced misses %s",
    async (forced) => {
      const { values } = await runProgram(program, names, { target, forcedMisses: forced ? miss : undefined });
      expect(values).toEqual(answers);
    },
    60000,
  );
});
