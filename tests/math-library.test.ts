// #7566 — the Math library agrees with the running node bit for bit.
//
// One accuracy test for the library, parameterised by member: a member joins
// `MEMBERS` in the change that ports it to `src/stdlib/math/`. The expectation
// is always the running node's `Math.<member>` on a generated input set;
// nothing is stored. Every member also runs a deliberately wrong twin (the
// member's result scaled by one ulp), which must be reported as disagreeing,
// so the comparison is known to be able to fail.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildImports } from "../src/runtime.js";

const MEMBERS = ["exp", "log", "round", "sign"] as const;
type Member = (typeof MEMBERS)[number];
type Target = "standalone" | "wasi" | "gc";
type Unary = (x: number) => number;

const view = new DataView(new ArrayBuffer(8));
function fromWords(hi: number, lo: number): number {
  view.setUint32(0, hi);
  view.setUint32(4, lo);
  return view.getFloat64(0);
}
function neighbour(x: number, ulps: number): number {
  view.setFloat64(0, x);
  view.setBigUint64(0, view.getBigUint64(0) + BigInt(ulps));
  return view.getFloat64(0);
}

/** xorshift32 with a fixed seed: the same inputs on every run and every machine. */
function unaryInputs(): number[] {
  let state = 0x7566abcd;
  const next = (): number => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state;
  };
  const unit = (): number => next() / 4294967296;
  // Constants, range-reduction thresholds of the reference algorithms, and the extremes.
  const pivots = [
    0,
    1,
    2,
    10,
    0.5,
    Math.E,
    Math.PI,
    Math.LN2,
    Math.LN10,
    Math.SQRT2,
    Math.SQRT1_2,
    709.782712893384,
    745.1332191019411,
    2 ** -28,
    0.34657359027997264,
    1.0397207708399179,
    Number.MAX_VALUE,
    Number.MIN_VALUE,
    2.2250738585072014e-308,
    Number.EPSILON,
  ];
  const inputs = [NaN, Infinity, -Infinity, -0, 709.78, -745.13, 1e-5, 1e-4, 20, -20, 0.1, 0.3, 1e22];
  for (const pivot of pivots) {
    inputs.push(pivot, -pivot);
    if (pivot > 0) inputs.push(neighbour(pivot, 1), neighbour(pivot, -1), -neighbour(pivot, 1), -neighbour(pivot, -1));
  }
  for (let e = -1074; e <= 1023; e++) inputs.push(2 ** e);
  for (let e = -323; e <= 308; e++) inputs.push(Number(`1e${e}`));
  for (let i = -50; i <= 50; i++) inputs.push(i, i + 0.5);
  for (let i = 0; i < 200; i++) inputs.push(fromWords(next(), next()));
  for (const width of [4, 100, 1500]) for (let i = 0; i < 1000; i++) inputs.push((unit() - 0.5) * width);
  for (let i = 0; i < 2000; i++) inputs.push(unit() * 10 ** Math.floor(unit() * 40 - 20));
  return inputs;
}

const twinName = (member: Member): string => `${member}_twin`;

async function compileMembers(target: Target, members: readonly Member[]): Promise<Record<string, Unary>> {
  const source = members
    .map(
      (member) => `
export function ${member}(x: number): number { return Math.${member}(x); }
export function ${twinName(member)}(x: number): number { return Math.${member}(x) * 1.0000000000000002; }`,
    )
    .join("\n");
  const result = await compile(source, { target });
  if (!result.success) throw new Error(`${target} compile failed: ${JSON.stringify(result.errors)}`);
  const imports = buildImports(result.imports, undefined, result.stringPool);
  const { instance } = await WebAssembly.instantiate(result.binary, imports as WebAssembly.Imports);
  imports.setExports?.(instance.exports as Record<string, Function>);
  return instance.exports as unknown as Record<string, Unary>;
}

/** The inputs on which `ours` is not the very value node computes, as readable lines. */
function disagreements(member: Member, ours: Unary, inputs: readonly number[]): string[] {
  const node = Math[member];
  return inputs
    .filter((x) => !Object.is(ours(x), node(x)))
    .map((x) => `Math.${member}(${Object.is(x, -0) ? "-0" : x}) = ${ours(x)}, node: ${node(x)}`);
}

describe("#7566 Math library agrees with node", () => {
  const inputs = unaryInputs();

  for (const member of MEMBERS) {
    it(`Math.${member} — standalone, in a module that uses no other member`, async () => {
      const exports = await compileMembers("standalone", [member]);
      expect(disagreements(member, exports[member]!, inputs).slice(0, 10)).toEqual([]);
      expect(disagreements(member, exports[twinName(member)]!, inputs)).not.toEqual([]);
    });
  }

  for (const target of ["wasi", "gc"] as const) {
    it(`every ported member — ${target}`, async () => {
      const exports = await compileMembers(target, MEMBERS);
      for (const member of MEMBERS) {
        expect(disagreements(member, exports[member]!, inputs).slice(0, 10)).toEqual([]);
        expect(disagreements(member, exports[twinName(member)]!, inputs)).not.toEqual([]);
      }
    });
  }
});
