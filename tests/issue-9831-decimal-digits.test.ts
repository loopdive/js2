// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { buildNumberProgram } from "./helpers/number-programs.js";

const boundaries = [
  0,
  15,
  16,
  1023,
  1024,
  2 ** 31,
  2 ** 32 - 1,
  2 ** 32,
  Number.MAX_SAFE_INTEGER,
  ...Array.from({ length: 16 }, (_, i) => 10 ** i).flatMap((n) => [n - 1, n, n + 1]),
  ...Array.from({ length: 32 }, (_, i) => 2 ** i).flatMap((n) => [n - 1, n, n + 1]),
  1000100010,
  4000000009,
  -1,
  1.25,
  1e21,
];
const source = `
  export function run() {
    const values = [${boundaries.join(",")}, -0, NaN, Infinity];
    const expected = ${JSON.stringify([...boundaries, -0, NaN, Infinity].map(String))};
    const keys = {};
    for(let i=0;i<values.length;i++) {
      const n = values[i], s = expected[i];
      if (String(n) !== s || "[" + n + "]" !== "[" + s + "]") return i;
      keys[n] = i;
      if (keys[s] !== i) return i;
    }
    return -1;
  }`;

it.each(["wasmgc", "linear"] as const)(
  "formats counters and property keys on %s",
  async (backend) => {
    expect((await buildNumberProgram(source, backend)).value).toBe(-1);
  },
  60000,
);
