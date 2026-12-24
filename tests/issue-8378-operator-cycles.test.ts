// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8378 — whether a value may be a BigInt is one answer of a solver that all of a cycle's members share, so the answer
// must not depend on the member that is asked first. Each program holds the cycle once per order of its declarations.
import { afterEach, describe, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

type Literal = (value: number) => string;
const VALUES = [
  ["Numbers beside a BigInt", (value: number) => `${value}`],
  ["BigInts", (value: number) => `${value}n`],
] as const;
const HEAD = `var out = String(1n) + " "; function put(v) { out += typeof v + String(v) + " "; }\n`;

/** The members of a cycle a value goes round through an untyped parameter, and their uses; `i` makes the names unique. */
type Cycle = (n: Literal, i: string) => { readonly members: readonly string[]; readonly uses: string };
const CYCLES: Record<string, Cycle> = {
  "function results": (n, i) => ({
    members: [
      `function a${i}(n, v) { let s = ${n(1)}; s = b${i}(n, v); return s; }`,
      `function b${i}(n, v) { let t = ${n(2)}; t = n > 0 ? c${i}(n - 1, v) : v * v; return t; }`,
      `function c${i}(n, v) { let u = ${n(3)}; u = -a${i}(n, v); return u; }`,
    ],
    uses: `put(a${i}(3, ${n(7)})); put(b${i}(3, ${n(7)})); put(c${i}(3, ${n(7)}));`,
  }),
  "top-level bindings": (n, i) => ({
    members: [
      `function a${i}(v) { let s = ${n(1)}; s = g${i} - v; h${i} = s; return s; }`,
      `function b${i}(v) { let t = ${n(2)}; t = h${i} * v; g${i} = t; return t; }`,
      `let g${i} = ${n(0)}, h${i} = ${n(5)};`,
    ],
    uses: `put(a${i}(${n(7)})); put(b${i}(${n(7)})); put(a${i}(${n(7)}));`,
  }),
  locals: (n, i) => ({
    members: [
      `function a${i}(n, v) { let x = ${n(1)}, y = ${n(2)}, z = ${n(3)}; for (let i = 0; i < n; i++) { x = y; y = z; z = b${i}(v) - x; } return x; }`,
      `function b${i}(v) { let q = ${n(4)}; q = c${i}(v); return q; }`,
      `function c${i}(v) { let r = ${n(5)}; r = v; return r; }`,
    ],
    uses: `put(a${i}(3, ${n(7)})); put(b${i}(${n(7)})); put(c${i}(${n(7)}));`,
  }),
};
const ORDERS = ["012", "021", "102", "120", "201", "210"];

describe("#8378 — a value goes round a cycle, whichever member is compiled first", () => {
  for (const [values, n] of VALUES)
    it.each(Object.entries(CYCLES))(`%s: ${values}`, async (_, cycle) => {
      const copies = ORDERS.map((order) => {
        const { members, uses } = cycle(n, order);
        return `${[...order].map((member) => members[Number(member)]).join("\n")}\n${uses}`;
      });
      await agreesWithNode(HEAD + copies.join("\n"), false, runnerOptions());
    });
});
