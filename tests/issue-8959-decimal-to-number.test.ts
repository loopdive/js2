// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8959 — Number, parseFloat, JSON.parse and Number(BigInt) round a decimal correctly.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

const HEAD = `var out = ""; function add(v) { out += (1 / v === -Infinity ? "-0" : String(v)) + "|"; }
`;
const agrees = async (body: string) => {
  await yieldToRpc();
  await agreesWithNode(HEAD + body, true, runnerOptions(), freshRealmOut);
};
const TIMEOUT = 60_000;

/** A fixed sequence of random 64-bit words (xorshift64). */
function* words(): Generator<bigint> {
  let state = 0x9e37_79b9_7f4a_7c15n;
  for (;;) {
    state ^= BigInt.asUintN(64, state << 13n);
    state ^= state >> 7n;
    state ^= BigInt.asUintN(64, state << 17n);
    yield state;
  }
}

const bits = new DataView(new ArrayBuffer(8));
const doubleOf = (word: bigint): number => {
  bits.setBigUint64(0, BigInt.asUintN(63, word));
  return bits.getFloat64(0);
};

/** The exact decimal digits of the middle of two neighbouring doubles from 2^53 to 2^170. */
const middle = (word: bigint): bigint => ((word >> 11n) * 2n + 1n) << (word & 127n);

function decimals(): string[] {
  const random = words();
  const next = (): bigint => random.next().value as bigint;
  const texts: string[] = [];
  for (let i = 0; i < 150; i++) {
    const value = doubleOf(next());
    if (Number.isFinite(value)) texts.push(String(value), value.toExponential(17));
    texts.push(`${next()}e${Number(next() % 640n) - 340}`);
    const half = middle(next());
    texts.push(String(half), String(half + 1n), String(half - 1n), `${half}.${"0".repeat(20)}1`);
  }
  return [
    ...texts,
    ...["0", "-0", "-0.0", "0e999", "1e22", "1e23", "9007199254740993", "9007199254740993.0000000000001", "0.1e-6"],
    ...["5e-324", "2.4703282292062327e-324", "2.4703282292062328e-324", "2.2250738585072011e-308", "1e-400"],
    ...["1.7976931348623157e308", "1.7976931348623158e308", "1.7976931348623159e308", "1e309", "-1e400"],
    ...["1e4294967297", "1e-4294967297", `${"0".repeat(40)}1.5`, `0.${"0".repeat(330)}123e330`, "1".repeat(400)],
  ];
}

it(
  "Number, parseFloat and JSON.parse agree with node on random, halfway and extreme decimals",
  async () => {
    const texts = decimals();
    const json = texts.filter((text) => /^-?(0|[1-9])/.test(text) && !/^-?0\d/.test(text));
    await agrees(`
var texts = ${JSON.stringify(texts)}, json = ${JSON.stringify(json)};
for (var i = 0; i < texts.length; i++) { add(Number(texts[i])); add(parseFloat(texts[i])); }
for (var j = 0; j < json.length; j++) add(JSON.parse(json[j]));`);
  },
  TIMEOUT,
);

it(
  "keeps the prefix grammar of parseFloat and the whole grammar of Number",
  async () => {
    await agrees(`
var texts = ["1e", "1e+", "1e-", "1.5e", "1.5x", " 12e0 ", "3.25e2.5", "-1e-", "+.5", ".5.5", "5.", ".", "+", "-", " - ", "+0", "-0x1", "", "e5", "1 2",
  "12345678901234567890e", "12345678901234567890.5x", "9007199254740993e+x"];
for (var i = 0; i < texts.length; i++) { add(Number(texts[i])); add(parseFloat(texts[i])); }`);
  },
  TIMEOUT,
);

it(
  "rounds a BigInt to the nearest number, ties to even",
  async () => {
    await agrees(`
var values = [2n ** 64n + 2049n, 2n ** 64n + 2048n, 2n ** 64n + 6144n, 8692288669465520321414345n, 2n ** 53n + 1n,
  2n ** 1024n - 2n ** 970n, 2n ** 1024n - 2n ** 970n - 1n, 12n, 0n];
for (var i = 0; i < values.length; i++) { add(Number(values[i])); add(Number(-values[i])); }`);
  },
  TIMEOUT,
);
