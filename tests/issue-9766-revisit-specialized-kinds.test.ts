// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { expected, runAll, type VectorProgramTarget } from "./helpers/number-vector-programs.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

const CHAIN = `function f(n) {
  if (n < -4) return f(n + 1);
  let a = n + 1;
  let b = typeof a === "number" ? a + 1 : "foo";
  let c = typeof b === "number" ? b + 1 : "bar";
  let d = typeof c === "number" ? c + 1 : "baz";
  return d + 1;
}`;

describe("#9766 successive type tests", () => {
  it("keeps the result of successive numeric tests unboxed through recursion", async () => {
    const { wat = "" } = await compile(`export ${CHAIN}`, {
      fileName: "a.js",
      target: "standalone",
      emitWat: true,
      ir: true,
    });
    const calls = watCallTargets(wat, watFunction(wat, "f$guessed"));
    expect(calls).toContain("f$guessed");
    expect(calls).not.toContain("__box_number");
    expect(calls).not.toContain("__unbox_number");
  }, 60_000);

  it.each<VectorProgramTarget>(["standalone", "linear"])(
    "observes exactly the original conversions on %s",
    async (target) => {
      const program = `${CHAIN}
      let calls = 0;
      const valued = { valueOf() { calls++; return 3; } };
      const throwing = { valueOf() { calls++; throw new RangeError("bad"); } };
      export function run() {
        const input = [-7, -0, 0.5, Infinity, NaN, "3", false, null, valued, throwing];
        let ok = 0;
        for (let i = 0; i < input.length; i++) {
          try {
            const result = f(input[i]);
            if (Object.is(result, [1, 5, 5.5, Infinity, NaN, "baz1", 5, 5, 8][i])) ok += 1 << i;
          } catch (e) {
            if (i === 9 && e instanceof RangeError) ok += 1 << i;
          }
        }
        return calls * 1024 + ok;
      }`;
      const { values } = await runAll(program, ["run"], target);
      expect(expected(program)).toBe(4095);
      expect(values[0]).toBe(expected(program));
    },
    60_000,
  );
});
