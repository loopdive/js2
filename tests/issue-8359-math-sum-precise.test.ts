// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8359 — `Math.sumPrecise` (§21.3.2.34) on the Prepared path. The node this suite runs on has no `Math.sumPrecise`,
// so the answers of the first program are written out from the specification and those of the second come from an
// exact BigInt sum of the same doubles (`exactSum`), on inputs weighted to the overflow boundary.
import { afterEach, expect, it, vi } from "vitest";
import { runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 900_000;

/** `body`'s `out` is `expected`, and a program asserting another `out` throws. */
async function answers(body: string, expected: string): Promise<void> {
  const asserting = (answer: string) => `${body}\nif (out !== ${JSON.stringify(answer)}) throw 1;`;
  expect(await runPrepared(asserting(expected), runnerOptions())).toBe("returned");
  expect(await runPrepared(asserting(`${expected}!`), runnerOptions())).toBe("threw");
}

it(
  "sums iterables of Numbers: the special values, a generator, no conversion, a closed iterator, a detached call",
  async () =>
    answers(
      `function t(f) { try { f(); return "ok"; } catch (e) { return e.constructor.name; } }
function* gen() { yield 1; yield 2; }
var seen = { calls: 0, closed: 0, steps: 0 };
var coercible = { valueOf: function () { seen.calls++; return 1; }, toString: function () { seen.calls++; return "1"; } };
var iterable = {};
iterable[Symbol.iterator] = function () {
  return { next: function () { seen.steps++; return { done: false, value: seen.steps < 3 ? seen.steps : "x" }; }, return: function () { seen.closed++; return {}; } };
};
var out = "";
function sum(items) { out += Math.sumPrecise(items) + ","; }
sum([1, 2, 3]); sum([1e308, 1e308, 0.1, 0.1, 1e30, 0.1, -1e30, -1e308, -1e308]); sum([1e308, 1e308]); sum([0.1, -0.1]);
out += 1 / Math.sumPrecise([]) + ","; out += 1 / Math.sumPrecise([-0, -0]) + ","; out += 1 / Math.sumPrecise([-0, 0]) + ",";
sum([NaN, Infinity, -Infinity]); sum([Infinity, -Infinity, 1]); sum([1, -Infinity, 1e308, 1e308]); sum(gen()); sum(new Set([4, 5]));
out += "|" + t(function () { Math.sumPrecise(); }); out += t(function () { Math.sumPrecise({}); }); out += t(function () { sum([1, "2"]); });
out += t(function () { sum([coercible]); }); out += t(function () { sum([NaN, coercible]); }) + seen.calls;
out += t(function () { sum(iterable); }) + seen.steps + seen.closed;
var detached = Math.sumPrecise; out += "|" + detached([1.5, 2.5]) + Math.sumPrecise.length + Math.sumPrecise.name;`,
      "6,0.30000000000000004,Infinity,0,-Infinity,-Infinity,Infinity,NaN,NaN,-Infinity,3,9," +
        "|TypeErrorTypeErrorTypeErrorTypeErrorTypeError0TypeError31|41sumPrecise",
    ),
  SLOW,
);

/** The exactly rounded sum of the finite doubles `values`: their integer sum in units of 2^-1074, rounded once. */
function exactSum(values: readonly number[]): number {
  const view = new DataView(new ArrayBuffer(8));
  let sum = 0n;
  for (const value of values) {
    view.setFloat64(0, value);
    const bits = view.getBigUint64(0);
    const exponent = (bits >> 52n) & 0x7ffn;
    const fraction = bits & 0xfffffffffffffn;
    const magnitude = exponent === 0n ? fraction : (fraction | (1n << 52n)) << (exponent - 1n);
    sum += bits >> 63n ? -magnitude : magnitude;
  }
  const negative = sum < 0n;
  if (negative) sum = -sum;
  const length = sum.toString(2).length;
  let scale = -1074;
  if (length > 53) {
    const dropped = BigInt(length - 53);
    const [rest, half] = [sum & ((1n << dropped) - 1n), 1n << (dropped - 1n)];
    sum >>= dropped;
    if (rest > half || (rest === half && (sum & 1n) === 1n)) sum += 1n;
    scale += length - 53;
  }
  // Two steps: 2^scale alone underflows or overflows where the product does not.
  const half = Math.trunc(scale / 2);
  const magnitude = Number(sum) * 2 ** half * 2 ** (scale - half);
  return negative ? -magnitude : magnitude;
}

/** A deterministic generator of doubles, a third of them at the top of the finite range. */
function boundaryVectors(count: number): number[][] {
  let seed = 0x9e3779b9;
  const random = () => {
    seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x297a2d39) | 0;
    return ((seed ^ (seed >>> 13)) >>> 0) / 2 ** 32;
  };
  const sign = () => (random() < 0.5 ? -1 : 1);
  const top = [2 ** 1023, 2 ** 1023 - 2 ** 970, Number.MAX_VALUE, 2 ** 970, 2 ** 971];
  const one = () =>
    random() < 0.35
      ? sign() * top[Math.floor(random() * top.length)]!
      : sign() * (1 + random()) * 2 ** (Math.floor(random() * 2090) - 1070);
  return Array.from({ length: count }, () => Array.from({ length: 1 + Math.floor(random() * 9) }, one));
}

/**
 * Values whose exponents rise by two and whose lowest bit is set: each addition loses one tie bit, so the exact sum
 * needs a partial per value. `sign` alternates or not.
 */
const ladder = (sign: (index: number) => number): number[] =>
  Array.from({ length: 1019 }, (_, index) => sign(index) * (2 ** 52 + 1) * 2 ** (2 * index - 1070));

const literal = (value: number): string => (Object.is(value, -0) ? "-0" : String(value));

it(
  "rounds once, exactly: sums through overflow and back, ties at the largest finite double, a partial per value",
  async () => {
    const vectors = [...boundaryVectors(160), ladder(() => 1), ladder((index) => (index % 3 ? 1 : -1))];
    const expected = vectors.map(exactSum);
    // The generator reaches what the test is for.
    expect(expected.filter((sum) => Math.abs(sum) === Number.MAX_VALUE).length).toBeGreaterThan(3);
    expect(expected.filter((sum) => Math.abs(sum) === Infinity).length).toBeGreaterThan(10);
    const rows = (values: readonly number[]) => `[${values.map(literal).join(", ")}]`;
    await answers(
      `var vectors = [${vectors.map(rows).join(",\n")}];
var expected = ${rows(expected)};
var out = "";
for (var i = 0; i < vectors.length; i++) {
  var sum = Math.sumPrecise(vectors[i]);
  if (sum !== expected[i] || (sum === 0 && 1 / sum !== 1 / expected[i])) out += i + ":" + sum + " ";
}`,
      "",
    );
  },
  SLOW,
);
