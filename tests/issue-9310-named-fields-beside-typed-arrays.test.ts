// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9310 — a write to a name that is no canonical numeric string never writes a typed array's element.
import { expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";

const SOURCE = `
function Pair(car, cdr) { this.car = car; this.cdr = cdr; }
const numbers = new Float64Array(2);
function answer(n) {
  const [pair, answers] = [new Pair(n, new Pair("in", null)), []];
  numbers["1.5"] = 3; numbers["-0"] = 1; numbers["NaN"] = 2; numbers["Infinity"] = 1;
  numbers["1"] = "7"; numbers["1e3"] = 5; numbers.car = "own";
  for (const key in numbers) answers.push(key + "=" + numbers[key]);
  return pair.car + pair.cdr.car + answers.join() + ("1.5" in numbers) + ("NaN" in numbers);
}`;
const ANSWER = "1in0=0,1=7,1e3=5,car=ownfalsefalse";

async function compiledBinary(source: string): Promise<Uint8Array> {
  const build = await compilePreparedBenchmark(typedEntryProgram(source, [{ name: "run", arity: 1 }], "main.mjs"), {
    target: "standalone",
  });
  if (!build.ok) throw new Error(build.error);
  return build.binary;
}

it("keeps what each kind of name does on a typed array and an object", async () => {
  const right = `export function run(n) { return answer(n) === ${JSON.stringify(ANSWER)} ? 1 : 0; }`;
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(await compiledBinary(`${SOURCE}\n${right}`)));
  (exports.__module_init as (() => void) | undefined)?.();
  expect((exports.run as (n: number) => number)(1)).toBe(1);
}, 120_000);

it("asks for an element only where the name can be one", async () => {
  const size = async (name: string) => {
    const build = await compiledBinary(
      `const numbers = new Float64Array(2); const point = {};
       export function run(n) { const o = n > 1 ? numbers : point; o[${JSON.stringify(name)}] = n > 2 ? n : "1"; return 1; }`,
    );
    return build.length;
  };
  expect(await size("car")).toBeLessThan(await size("1.5"));
}, 120_000);
