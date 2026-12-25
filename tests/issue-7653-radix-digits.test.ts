// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7653 — the radix formatter's digits are V8's. Its source runs here as JavaScript, over kernels that throw on an
// index outside the buffer; `issue-7350-b3e-number-radix.test.ts` runs it compiled.
import { expect, it } from "vitest";
import { irVal } from "../src/ir/core/types.js";
import { numToStringRadixDef } from "../src/stdlib/number-format.js";
import { ts } from "../src/ts-api.js";

type Units = Uint16Array;
const inside = (units: Units, index: number): number => {
  if (!(index >= 0 && index < units.length)) throw new RangeError(`index ${index} of ${units.length}`);
  return index;
};
const KERNELS = {
  __nfd_new: (size: number): Units => new Uint16Array(size),
  __nfd_get: (units: Units, index: number): number => units[inside(units, index)]!,
  __nfd_set: (units: Units, index: number, value: number): void => {
    units[inside(units, index)] = value;
  },
  __nfd_fin: (units: Units, length: number): string => String.fromCharCode(...units.subarray(0, length)),
};

const { name, source } = numToStringRadixDef(irVal({ kind: "f64" }));
const script = ts.transpile(source.replace("export function", "function"), { target: ts.ScriptTarget.ES2022 });
const format = new Function(...Object.keys(KERNELS), `${script}; return ${name};`)(...Object.values(KERNELS)) as (
  value: number,
  radix: number,
) => string;

const RADICES = Array.from({ length: 35 }, (_, index) => index + 2).filter((radix) => radix !== 10);
const agrees = (value: number) => {
  for (const radix of RADICES)
    if (format(value, radix) !== value.toString(radix))
      expect(format(value, radix), `${value} in radix ${radix}`).toBe(value.toString(radix));
};

it("the edges of the double range and of the buffer", () => {
  const edges = [0, 0.1, 0.5, 1 / 3, 123.456, 0.9999999999999999, 35.99999999999999, 1e-30, 9.9e-31, 1e21, 5e-324];
  edges.push(2 ** 53 - 1, 2 ** 53, 2 ** 53 + 2, 2 ** 52 + 0.5, Number.MAX_VALUE, Infinity, NaN);
  for (const edge of edges) for (const value of [edge, -edge]) agrees(value);
});

it("every power of two and its neighbour", () => {
  for (let exponent = -1074; exponent < 1024; exponent += 3) {
    agrees(2 ** exponent);
    agrees(2 ** exponent * (1 + Number.EPSILON));
  }
});

it("pseudorandom bit patterns, fractions and whole numbers", () => {
  const view = new DataView(new ArrayBuffer(8));
  let state = 7653;
  const next = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0);
  for (let round = 0; round < 1500; round++) {
    view.setUint32(0, next());
    view.setUint32(4, next());
    const fraction = next() / 2 ** 32 + next() / 2 ** 64;
    agrees(view.getFloat64(0));
    agrees(fraction);
    agrees(Math.floor(fraction * 2 ** 53) * 2 ** (round % 12));
  }
});
