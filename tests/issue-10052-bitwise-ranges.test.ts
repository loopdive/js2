// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10052) The integers a bitwise operator answers are known without its operands: `counts[key & 255]` surely finds an
 * element of 256. Each program runs compiled and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import type { IntegerRange } from "../src/ir/analysis/integer-range.js";
import { bitwiseRange } from "../src/ir/analysis/operator-ranges.js";
import type { IrBinop } from "../src/ir/core/nodes.js";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";
import {
  buildNumberProgram,
  expectedNumber,
  numberProgramSource,
  type NumberProgram,
  seen,
} from "./helpers/number-programs.js";

const OPERATORS: readonly [IrBinop, (left: number, right: number) => number][] = [
  ["js.bitand", (left, right) => left & right],
  ["js.bitor", (left, right) => left | right],
  ["js.bitxor", (left, right) => left ^ right],
  ["js.shl", (left, right) => left << right],
  ["js.shr_s", (left, right) => left >> right],
  ["js.shr_u", (left, right) => left >>> right],
];
const BOUNDS = [-(2 ** 53) + 1, -(2 ** 32), -(2 ** 31) - 1, -(2 ** 31), -33, -1, 0, 1, 5, 31, 32, 255];
const EDGES = [...BOUNDS, 2 ** 31 - 1, 2 ** 31, 2 ** 32 - 1, 2 ** 32 + 7, 2 ** 53 - 1];
const RANGES: readonly IntegerRange[] = EDGES.flatMap((min) =>
  EDGES.filter((max) => max >= min).map((max) => ({ min, max })),
);
/** The ends of the range, the edges inside it, and next to each a fraction. */
const members = ({ min, max }: IntegerRange): readonly number[] =>
  EDGES.flatMap((edge) => [edge, edge + 0.5, edge - 0.5]).filter((value) => value >= min && value <= max);

describe("the range of a bitwise operator", () => {
  it.each(OPERATORS)("%s holds every answer", (op, compute) => {
    const wrong: string[] = [];
    for (const left of [undefined, ...RANGES])
      for (const right of [undefined, ...RANGES]) {
        const { min, max } = bitwiseRange(op, left, right)!;
        for (const a of members(left ?? { min: -Infinity, max: Infinity }))
          for (const b of members(right ?? { min: -Infinity, max: Infinity })) {
            const answer = compute(a, b);
            if (answer < min || answer > max) wrong.push(`${a}, ${b}: ${answer} is not in ${min} to ${max}`);
          }
      }
    expect(wrong.slice(0, 3)).toEqual([]);
  });
  it("is as narrow as a mask or a shift makes it", () => {
    const only = (value: number) => ({ min: value, max: value });
    expect(bitwiseRange("js.bitand", undefined, only(255))).toEqual({ min: 0, max: 255 });
    expect(bitwiseRange("js.bitand", { min: 0, max: 7 }, undefined)).toEqual({ min: 0, max: 7 });
    expect(bitwiseRange("js.shr_u", undefined, only(24))).toEqual({ min: 0, max: 255 });
    expect(bitwiseRange("js.shr_s", undefined, only(24))).toEqual({ min: -128, max: 127 });
    expect(bitwiseRange("f64.add", only(1), only(1))).toBeUndefined();
  });
});

const DATA = `const C = new Int32Array(8), K = new Uint32Array(16), S = new Uint32Array(16);
for (let i = 0; i < 16; i++) K[i] = i * 0x9e3779b1;
`;
/** The arrays stay memory of numbers, also where a function gets them. */
const MEMORY: Readonly<Record<string, NumberProgram>> = {
  "a pass of a radix sort": [
    `${DATA}
     function pass(source, to, bits) {
       C.fill(0);
       for (let i = 0; i < 16; i++) C[(source[i] >>> bits) & 7]++;
       for (let i = 0, sum = 0; i < 8; i++) { const n = C[i]; C[i] = sum; sum += n; }
       for (let i = 0; i < 16; i++) {
         const key = source[i], bucket = (key >>> bits) & 7, place = C[bucket];
         to[place] = key; C[bucket] = place + 1;
       }
     }`,
    "pass(K, S, 0); pass(S, K, 3); let s = 0; for (let i = 0; i < 16; i++) s = (s * 31 + K[i]) % 1000003; return s;",
  ],
  "an unsigned shift": [
    `${DATA}function put(to, key) { const place = C[key >>> 29]; to[place] = key; }`,
    "for (let i = 0; i < 8; i++) C[i] = 7 - i; put(K, +K[3]); put(S, +K[5]); return K[0] % 1009 + S[5] % 1009;",
  ],
  "a mask on the left, held by a constant": [
    `${DATA}const MASK = 7; function put(to, i) { const place = C[MASK & i]; to[place] = i; }`,
    "for (let i = 0; i < 8; i++) C[i] = i ^ 1; for (let i = -20; i < 20; i++) { put(K, i); put(S, 3); } return K[2] + S[2];",
  ],
};
/** What must not count as known. */
const EITHER: Readonly<Record<string, NumberProgram>> = {
  "a mask that lets one element more through": seen(
    `${DATA}function put(to, i) { const place = C[i & 8]; to[place] = i; return place; }`,
    "for (let i = 0; i < 20; i += 3) { out.push(put(K, i), put(C, i)); }",
  ),
  "a signed shift": seen(
    `${DATA}function put(to, i) { const place = C[i >> 29]; to[place] = i; return place; }`,
    "for (let i = 0; i < 16; i += 3) out.push(put(K, K[i]), put(C, K[i]));",
  ),
  "a mask that is negative": seen(DATA, "for (let i = 0; i < 16; i++) out.push(C[K[i] & -8]);"),
  "a length whose operand is a call": seen(
    "let calls = 0; function next() { return ++calls; } const N = new Int32Array((next() & 0) + 4);",
    "N[3] = 5; out.push(calls, N.length, N[3], N[4]);",
  ),
  "lengths whose operands throw": seen(
    `const n = 1; function length(make) { try { return make().length; } catch (e) { return e.name; } }`,
    `out.push(length(() => new Int32Array((++n & 0) + 4)), length(() => new Int32Array(((n = 5) & 0) + 4)),
       length(() => new Int32Array(((1 in 2) & 0) + 4)));`,
  ),
  "a remainder of a product past int32": seen(
    DATA,
    `for (let i = 0; i < 8; i++) C[i] = i;
     for (let i = 0; i < 16; i++) { const k = K[i] & 0x7fffffff; out.push(C[(k * 3) % 7], "abcdefgh".charCodeAt((k * 3) % 7)); }`,
  ),
  "a length whose negated operand is a call": seen(
    "let calls = 0; function next() { return ++calls; } const N = new Int32Array(4 - -(next() & 0));",
    "N[3] = 5; out.push(calls, N.length, N[3], N[4]);",
  ),
  "the length of a filled array whose operand is a call": seen(
    "let calls = 0; function next() { return ++calls; }",
    "const a = []; for (let i = 0; i < (next() & 0) + 3; i++) a.push(i * 2); out.push(calls, a.length, a[2]);",
  ),
  "an operand with a valueOf": seen(
    `${DATA}let asked = 0; const o = { valueOf() { asked++; return 13; } };`,
    "C[5] = 9; out.push(C[o & 7], C[o & 7], asked);",
  ),
  "an operand that is a BigInt": seen(
    `${DATA}function at(i) { try { return C[i & 7]; } catch (e) { return e instanceof TypeError ? 1 : 2; } }`,
    "C[3] = 4; out.push(at(3), at(3n), at('11'), at(undefined));",
  ),
  "two operands that are BigInts": seen(
    `${DATA}function at(i, k) { return C[i & k]; }`,
    "C[3] = 4; out.push(at(3n, 7n), at(3, 7), at(8n, 8n));",
  ),
  "a remainder of a bitwise answer": seen(
    DATA,
    "for (let i = 0; i < 8; i++) C[i] = i; for (let i = -9; i < 9; i++) out.push(C[(i | 0) % 8], C[(i & 15) % 8]);",
  ),
  "a loop to a masked bound that changes": seen(
    DATA,
    "let n = 13; for (let i = 0; i < (n & 7); i++) { C[i] = i + 1; n = n * 5 + 1; out.push(i, C[i], C[i + 1]); }",
  ),
};

describe.each(["wasmgc", "linear"] as const)("indexes out of bitwise operators on %s", (backend) => {
  const compare = async (program: NumberProgram) => {
    const source = numberProgramSource(program);
    const built = await buildNumberProgram(source, backend);
    expect(built.value).toBe(expectedNumber(source));
    return built;
  };
  it.each(Object.entries(MEMORY))("%s", async (_name, program) => {
    expect((await compare(program)).realm).toBe(false);
  });
  it.each(Object.entries(EITHER))("%s", async (_name, program) => void (await compare(program)));
});

it("takes a remainder of the product itself in the direct compiler", async () => {
  const source = `export function run(x) { const k = x & 0x7fffffff; return "abcdefgh".charCodeAt((k * 3) % 7); }`;
  const result = await compileMulti({ "main.js": source }, "main.js", {
    target: "standalone",
    ir: false,
    allowJs: true,
  });
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource));
  expect((exports.run as (x: number) => number)(-1)).toBe("abcdefgh".charCodeAt((0x7fffffff * 3) % 7));
});
