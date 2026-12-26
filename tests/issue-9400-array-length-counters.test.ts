// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9400: counters up to the length of a proven array, also where the length needs more than 31 bits. */
import { describe, expect, it } from "vitest";
import { engineAnswerOf, hadArrays, run } from "./helpers/sealed-programs.js";

const same = async (body: string): Promise<void> => {
  const source = `class B { constructor(x) { this.x = x; } }
    class L { constructor(e) { this.e = e; } }
    function test() { const l = new L([new B(1), new B(2), new B(4)]), out = []; ${body} return out.join(); }`;
  const { answer } = await run(source);
  expect([answer, hadArrays()]).toEqual([engineAnswerOf(source), true]);
};

describe("#9400 counters up to an array's length", { timeout: 240_000 }, () => {
  it("counts through pairs", () =>
    same(
      `const n = l.e.length; for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { l.e[i].x -= 0.5; out.push(i, j, l.e[i].x - l.e[j].x); }`,
    ));

  it("counts past 31 bits", () =>
    same(`l.e[3000000000] = new B(8); const n = l.e.length; out.push(n);
      for (let i = n - 3; i < n; i++) { const b = l.e[i]; out.push(i, b === undefined ? "-" : b.x); }
      for (let i = 2147483646; i < n; i += 400000000) out.push(i, l.e[i] === undefined);
      let k = 0; for (let i = n - 1; i >= n - 2; i--) for (let j = i + 1; j <= n + 1; j++) k += j - i; out.push(k);`));

  it("counts to the greatest length and past it", () =>
    same(`l.e.length = 4294967295; const n = l.e.length; for (let i = n - 2; i <= n + 1; i++) out.push(i, l.e[i] === undefined, i + 1, -i);
      let i = n; i++; i++; out.push(i, i | 0, i / 2); l.e.length = 2; out.push(l.e.length - 3, (l.e.length - 3) / 2);`));

  it("multiplies, divides and compares lengths", () =>
    same(
      `l.e.length = 4000000000; const n = l.e.length; out.push(n * n, n / 3, n % 7, n - 4100000000, n | 0, n >>> 1, n >> 1, n > -1, n === 4000000000, Math.max(n, 5), -n, 1 / (n - n));`,
    ));
});
