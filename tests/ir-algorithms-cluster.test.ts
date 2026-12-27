// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #2856 — the parts of the playground's algorithms.ts, and the whole program: js2 answers what Node answers.
import { describe, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";
import { js2Exports } from "./helpers/both-answers.js";

async function expectAnswer(source: string, fn: string, args: unknown[], expected: unknown): Promise<void> {
  expect((await js2Exports(source))[fn]!(...args)).toBe(expected);
}

describe("#2856 C1 — if and early return in a loop body", () => {
  it("if (no else) inside a for body", async () => {
    await expectAnswer(
      `export function main(): number {
         let s = 0;
         for (let i = 0; i < 10; i++) { if (i % 2 === 0) s = s + i; }
         return s;
       }`,
      "main",
      [],
      20,
    );
  });

  it("if/else inside a while body (binary search halving)", async () => {
    await expectAnswer(
      `function bs(arr: number[], target: number): number {
         let lo = 0;
         let hi = arr.length - 1;
         while (lo <= hi) {
           const mid = (lo + hi) >> 1;
           const v = arr[mid];
           if (v === target) return mid;
           if (v < target) { lo = mid + 1; } else { hi = mid - 1; }
         }
         return -1;
       }
       export function main(): number {
         const sorted = [1, 3, 5, 8, 13, 21, 34, 55, 89, 144];
         return bs(sorted, 13) * 100 + bs(sorted, 34) * 10 + (bs(sorted, 7) + 1);
       }`,
      "main",
      [],
      460,
    );
  });

  it("early value return from inside a while loop", async () => {
    await expectAnswer(
      `function firstAbove(arr: number[], limit: number): number {
         let i = 0;
         while (i < arr.length) {
           if (arr[i] > limit) return arr[i];
           i++;
         }
         return -1;
       }
       export function main(): number {
         const xs = [3, 9, 4, 17, 2];
         return firstAbove(xs, 8) * 1000 + firstAbove(xs, 100);
       }`,
      "main",
      [],
      8999,
    );
  });

  it("early bare return from a loop in a void function", async () => {
    await expectAnswer(
      `let seen = 0;
       function scan(n: number): void {
         for (let i = 0; i < n; i++) {
           if (i === 3) return;
           seen = seen + 1;
         }
       }
       export function main(): number {
         scan(10);
         return seen;
       }`,
      "main",
      [],
      3,
      // `seen` is a module-scope mutable binding — scan/main stay legacy;
      // the point is behavior stays correct (no claim expected).
    );
  });

  it("early return inside try/finally runs the finally", async () => {
    // The selector must NOT claim an early return under a finally — a Wasm
    // `return` would skip the inlined finally. Behavior parity is the bar.
    await expectAnswer(
      `function f(n: number): number {
         let cleanup = 0;
         for (let i = 0; i < n; i++) {
           try {
             if (i === 1) return 100 + cleanup;
           } finally {
             cleanup = cleanup + 1;
           }
         }
         return cleanup;
       }
       export function main(): number { return f(5); }`,
      "main",
      [],
      101,
    );
  });
});

describe("#2856 C2 — element store arr[i] = v", () => {
  it("in-place swap writes (quicksort)", async () => {
    await expectAnswer(
      `function quicksort(arr: number[], lo: number, hi: number): void {
         if (lo >= hi) return;
         const pivot = arr[hi];
         let i = lo - 1;
         for (let j = lo; j < hi; j++) {
           if (arr[j] <= pivot) {
             i++;
             const tmp = arr[i];
             arr[i] = arr[j];
             arr[j] = tmp;
           }
         }
         const tmp = arr[i + 1];
         arr[i + 1] = arr[hi];
         arr[hi] = tmp;
         const p = i + 1;
         quicksort(arr, lo, p - 1);
         quicksort(arr, p + 1, hi);
       }
       export function main(): number {
         const unsorted = [5, 2, 8, 1, 9, 3, 7, 4, 6, 0];
         quicksort(unsorted, 0, unsorted.length - 1);
         let acc = 0;
         for (let i = 0; i < 10; i++) { acc = acc * 10 + unsorted[i]; }
         return acc;
       }`,
      "main",
      [],
      123456789,
    );
  });

  it("growing store — write past the end grows capacity and length", async () => {
    await expectAnswer(
      `export function main(): number {
         const a = [9];
         for (let i = 0; i < 6; i++) { a[i] = i + 1; }
         return a.length * 1000000 + a[0] * 10 + a[5];
       }`,
      "main",
      [],
      6000016,
    );
  });

  it("store through a param (possibly-null vec) round-trips", async () => {
    await expectAnswer(
      `function w(a: number[], i: number, v: number): number { a[i] = v; return a[i]; }
       export function main(): number { const xs = [1, 2, 3]; return w(xs, 1, 42); }`,
      "main",
      [],
      42,
    );
  });

  it("reassigned vector locals and parameters", async () => {
    await expectAnswer(
      `function sum(arr: number[]): number {
         let total = 0;
         for (let i = 0; i < arr.length; i++) {
           total += arr[i];
           if (i === 1) arr = [9, 9];
         }
         return total;
       }
       export function main(): number {
         let xs: number[] = [1, 2, 3, 4];
         const result = sum(xs);
         xs = [7, 8];
         return result * 100 + xs[1];
       }`,
      "main",
      [],
      308,
    );
  });
});

describe("#2856 C3 — module-scope Map + strict undefined-compare", () => {
  it("memoized fib through a module-scope Map", async () => {
    await expectAnswer(
      `const cache = new Map<number, number>();
       function memo(n: number): number {
         if (n < 2) return n;
         const hit = cache.get(n);
         if (hit !== undefined) return hit;
         const v = memo(n - 1) + memo(n - 2);
         cache.set(n, v);
         return v;
       }
       export function main(): number { return memo(30); }`,
      "main",
      [],
      832040,
    );
  });

  it("two exports share a module-scope Map", async () => {
    const src = `const shared = new Map<number, number>();
       export function writer(k: number, v: number): number {
         let i = 0;
         while (i < 1) { shared.set(k, v); i++; }
         return i;
       }
       export function reader(k: number): number {
         outer: {
           const hit = shared.get(k);
           if (hit !== undefined) return hit;
         }
         return -1;
       }`;
    const { writer, reader } = await js2Exports(src);
    writer!(7, 4200);
    expect(reader!(7)).toBe(4200);
    expect(reader!(8)).toBe(-1);
  });

  it("strict undefined-compare folds on an f64 operand", async () => {
    await expectAnswer(
      `function f(x: number): number {
         if (x !== undefined) return 1;
         return 0;
       }
       export function main(): number { return f(5); }`,
      "main",
      [],
      1,
    );
  });
});

describe("#2856 C4 — array literal + C-style loop", () => {
  it("constructed vec read inside a for body", async () => {
    await expectAnswer(
      `export function main(): number {
         const a = [1, 2, 3, 4];
         let s = 0;
         for (let i = 0; i < 4; i++) { s = s + a[i]; }
         return s;
       }`,
      "main",
      [],
      10,
    );
  });

  it("constructed vec read in a while cond", async () => {
    await expectAnswer(
      `export function main(): number {
         const a = [10, 20, 0, 5];
         let i = 0;
         let s = 0;
         while (a[i] > 0) { s = s + a[i]; i++; }
         return s;
       }`,
      "main",
      [],
      30,
    );
  });

  it("vec constructed inside the loop body (fresh per iteration)", async () => {
    await expectAnswer(
      `export function main(): number {
         let s = 0;
         for (let i = 0; i < 3; i++) {
           const a = [i, i * 2, i * 3];
           s = s + a[0] + a[1] + a[2];
         }
         return s;
       }`,
      "main",
      [],
      18,
    );
  });

  it("literal-after-loop passed as a ref arg into a ref_null param", async () => {
    await expectAnswer(
      `function g(xs: number[]): number { let t = 0; for (const x of xs) { t += x; } return t; }
       export function main(): number {
         let acc = 0;
         for (let n = 0; n < 3; n++) { acc = acc + n; }
         const sorted = [1, 3, 5];
         return acc + g(sorted) + sorted.length;
       }`,
      "main",
      [],
      15,
    );
  });

  it("nested loops + do-while over a constructed vec", async () => {
    await expectAnswer(
      `export function main(): number {
         const a = [1, 2, 3];
         let s = 0;
         for (let i = 0; i < 3; i++) {
           let j = 0;
           while (j < 3) { s = s + a[i] * a[j]; j++; }
         }
         let k = 0;
         do { s = s + a[k]; k++; } while (k < 3);
         return s;
       }`,
      "main",
      [],
      42,
    );
  });
});

describe("#2856 — whole algorithms.ts component end-to-end", () => {
  // A trimmed copy of website/playground/examples/js/algorithms.ts.
  const ALGORITHMS = `
    function fibIter(n: number): number {
      let a = 0;
      let b = 1;
      for (let i = 0; i < n; i++) {
        const next = a + b;
        a = b;
        b = next;
      }
      return a;
    }
    const fibCache = new Map<number, number>();
    function fibMemo(n: number): number {
      if (n < 2) return n;
      const hit = fibCache.get(n);
      if (hit !== undefined) return hit;
      const v = fibMemo(n - 1) + fibMemo(n - 2);
      fibCache.set(n, v);
      return v;
    }
    function binarySearch(arr: number[], target: number): number {
      let lo = 0;
      let hi = arr.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const v = arr[mid];
        if (v === target) return mid;
        if (v < target) {
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      return -1;
    }
    function quicksort(arr: number[], lo: number, hi: number): void {
      if (lo >= hi) return;
      const pivot = arr[hi];
      let i = lo - 1;
      for (let j = lo; j < hi; j++) {
        if (arr[j] <= pivot) {
          i++;
          const tmp = arr[i];
          arr[i] = arr[j];
          arr[j] = tmp;
        }
      }
      const tmp = arr[i + 1];
      arr[i + 1] = arr[hi];
      arr[hi] = tmp;
      const p = i + 1;
      quicksort(arr, lo, p - 1);
      quicksort(arr, p + 1, hi);
    }
    function joinNums(arr: number[]): string {
      let s = "";
      for (let i = 0; i < arr.length; i++) {
        if (i > 0) s = s + ",";
        s = s + arr[i].toString();
      }
      return s;
    }
    export function main(): void {
      console.log("fib(10) iter = " + fibIter(10).toString() + " memo = " + fibMemo(10).toString());
      const sorted = [1, 3, 5, 8, 13, 21, 34, 55, 89, 144];
      console.log("indexOf(13) = " + binarySearch(sorted, 13).toString());
      console.log("indexOf(7)  = " + binarySearch(sorted, 7).toString());
      const unsorted = [5, 2, 8, 1, 9, 3, 7, 4, 6, 0];
      quicksort(unsorted, 0, unsorted.length - 1);
      console.log("after = [" + joinNums(unsorted) + "]");
    }`;

  it("prints what Node prints", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      (await js2Exports(ALGORITHMS)).main!();
      // Lines that belong together may arrive in one call.
      expect(log.mock.calls.flat().join("\n").split("\n")).toEqual([
        "fib(10) iter = 55 memo = 55",
        "indexOf(13) = 4",
        "indexOf(7)  = -1",
        "after = [0,1,2,3,4,5,6,7,8,9]",
      ]);
    } finally {
      log.mockRestore();
    }
  });

  it("compiles for standalone and wasi", async () => {
    for (const extra of [{ target: "standalone" as const }, { target: "wasi" as const }]) {
      const r = await compile(ALGORITHMS, { ...(extra as object) });
      expect(r.success, `compile ok under ${JSON.stringify(extra)}`).toBe(true);
    }
  });
});
