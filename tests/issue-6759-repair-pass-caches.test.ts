// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #6759 — the post-codegen repair passes got cheaper by caching, fusing and
// skipping work that provably cannot change their result. Every shortcut rests
// on an invariant; each test here pins one of them, so a later edit that breaks
// the invariant fails here instead of silently changing emitted bytes.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import type { Instr } from "../src/ir/types.js";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";

describe("#6759 instruction walker keeps pre-order and child order", () => {
  it("visits body, then, else, catches, catchAll in order", () => {
    const tag = (n: number): Instr => ({ op: "i32.const", value: n });
    const instrs: Instr[] = [
      tag(0),
      {
        op: "try",
        blockType: { kind: "empty" },
        body: [tag(1)],
        catches: [
          { tagIdx: 0, body: [tag(2)] },
          { tagIdx: 1, body: [tag(3)] },
        ],
        catchAll: [tag(4)],
      },
      { op: "if", blockType: { kind: "empty" }, then: [tag(5)], else: [tag(6)] },
      tag(7),
    ];
    const seen: number[] = [];
    walkInstructions(instrs, (i) => {
      if (i.op === "i32.const") seen.push(i.value);
    });
    expect(seen).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });
});

describe("#6759 inliner: memoized specialisation stays per constant vector", () => {
  it("computes the right result when one callee is specialised at several constant sites", async () => {
    const result = await compile(
      `
      function pick(mode: number, x: number): number {
        if (mode === 0) return x + 1;
        if (mode === 1) return x * 2;
        return x - 3;
      }
      export function run(x: number): number {
        let acc = 0;
        for (let i = 0; i < 3; i++) {
          acc += pick(0, x);
          acc += pick(1, x);
          acc += pick(0, x);
          acc += pick(2, x);
          acc += pick(-0, x);
        }
        return acc;
      }
      `,
      { target: "standalone", fileName: "pick.ts" } as never,
    );
    expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    const run = instance.exports.run as (x: number) => number;
    // Per iteration: (x+1) + 2x + (x+1) + (x-3) + (x+1); three iterations.
    expect(run(10)).toBe(3 * (11 + 20 + 11 + 7 + 11));
  });
});
