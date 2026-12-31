// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #5165 — the `tail-unhandled` residual of #2952: functions that END in a
// for/while/do loop (S1), returns out of a finally-LESS try/catch (S2), and
// functions that END in a try (S3).
//
// Every case runs the same program in js2 and, as the plain function next to it,
// in Node, and compares the answers.
//
// `while (true) { if (x) return 1; break; }` is the shape to watch: the `break`
// binds this loop, so control does reach the end of the function. A proof from
// the condition alone would emit `unreachable` there, a trap where JavaScript
// returns `undefined`.
import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";

/** `main()`'s answer, paired with `readState()`'s when `main` returns nothing. */
async function expectSameAsNode(source: string, inNode: () => unknown): Promise<void> {
  const { main, readState } = await js2Exports(source);
  const completion = main!();
  expect(readState ? [completion, readState()] : completion).toStrictEqual(inNode());
}

// ---------------------------------------------------------------------------
// S1 — tail for / while / do
// ---------------------------------------------------------------------------

describe("#5165 S1 — a function ENDING in a loop whose body returns", () => {
  it("tail `for` with an absent condition, non-void", async () => {
    await expectSameAsNode(
      `function findIndexOfThree(xs: number[]): number {
         for (let i = 0; ; i = i + 1) {
           if (xs[i] === 3) return i;
         }
       }
       export function main(): number {
         return findIndexOfThree([9, 7, 3, 1]);
       }`,
      () => {
        function findIndexOfThree(xs: number[]): number {
          for (let i = 0; ; i = i + 1) {
            if (xs[i] === 3) return i;
          }
        }
        return findIndexOfThree([9, 7, 3, 1]);
      },
    );
  });

  it("tail `while (true)`, non-void", async () => {
    await expectSameAsNode(
      `function firstAbove(xs: number[], limit: number): number {
         let i = 0;
         while (true) {
           if (xs[i] > limit) return i;
           i = i + 1;
         }
       }
       export function main(): number {
         return firstAbove([1, 2, 30, 4], 10);
       }`,
      () => {
        function firstAbove(xs: number[], limit: number): number {
          let i = 0;
          while (true) {
            if (xs[i] > limit) return i;
            i = i + 1;
          }
        }
        return firstAbove([1, 2, 30, 4], 10);
      },
    );
  });

  it("tail `do … while (true)`, non-void", async () => {
    await expectSameAsNode(
      `function firstAboveDo(xs: number[], limit: number): number {
         let i = 0;
         do {
           if (xs[i] > limit) return i;
           i = i + 1;
         } while (true);
       }
       export function main(): number {
         return firstAboveDo([5, 5, 5, 99], 10);
       }`,
      () => {
        function firstAboveDo(xs: number[], limit: number): number {
          let i = 0;
          do {
            if (xs[i] > limit) return i;
            i = i + 1;
            // biome-ignore lint/correctness/noConstantCondition: the constant condition IS the shape under test — this oracle must mirror the compiled source exactly
          } while (true);
        }
        return firstAboveDo([5, 5, 5, 99], 10);
      },
    );
  });

  it("tail loop with a return nested two `if`s deep", async () => {
    await expectSameAsNode(
      `function deepTailReturn(xs: number[]): number {
         for (let i = 0; ; i = i + 1) {
           if (xs[i] > 0) {
             if (xs[i] % 2 === 0) {
               return i;
             }
           }
         }
       }
       export function main(): number {
         return deepTailReturn([-2, 3, 7, 8, 1]);
       }`,
      () => {
        function deepTailReturn(xs: number[]): number {
          for (let i = 0; ; i = i + 1) {
            if (xs[i] > 0) {
              if (xs[i] % 2 === 0) {
                return i;
              }
            }
          }
        }
        return deepTailReturn([-2, 3, 7, 8, 1]);
      },
    );
  });

  it("VOID tail loop with a genuine fall-through returns undefined", async () => {
    // `main` IS the void function under test, so its completion value is what
    // the tail arm's implicit-empty-return terminator produces: undefined.
    await expectSameAsNode(
      `let total = 0;
       export function main(): void {
         const xs = [1, 2, 3];
         for (let i = 0; i < xs.length; i = i + 1) {
           total = total + xs[i];
         }
       }
       export function readState(): number {
         return total;
       }`,
      () => {
        let total = 0;
        const run = (): void => {
          const xs = [1, 2, 3];
          for (let i = 0; i < xs.length; i = i + 1) {
            total = total + xs[i]!;
          }
        };
        return [run() as unknown, total];
      },
    );
  });

  it("VOID tail loop that exits via `break` still returns undefined", async () => {
    // The break-falls-through shape that the NON-void arm must refuse is
    // perfectly safe in a void function: the fall-out reaches the implicit
    // empty return, which is exactly what JS produces.
    await expectSameAsNode(
      `let total = 0;
       export function main(): void {
         const xs = [4, 5];
         let i = 0;
         while (true) {
           if (i >= xs.length) break;
           total = total + xs[i];
           i = i + 1;
         }
       }
       export function readState(): number {
         return total;
       }`,
      () => {
        let total = 0;
        const run = (): void => {
          const xs = [4, 5];
          let i = 0;
          while (true) {
            if (i >= xs.length) break;
            total = total + xs[i]!;
            i = i + 1;
          }
        };
        return [run() as unknown, total];
      },
    );
  });

  it("a `break` binding the tail loop leaves a non-void function", async () => {
    // `while (true) { if (x) return 1; break; }` — the break makes the loop
    // fall through, so `unreachable` after it would be a reachable trap.
    await expectSameAsNode(
      `function breakFallsThrough(x: number): number {
         while (true) {
           if (x > 0) return 1;
           break;
         }
       }
       export function main(): number {
         return breakFallsThrough(5) + (breakFallsThrough(0) === undefined ? 10 : 20);
       }`,
      () => {
        function breakFallsThrough(x: number): number {
          while (true) {
            if (x > 0) return 1;
            break;
          }
          return undefined as unknown as number;
        }
        return breakFallsThrough(5) + (breakFallsThrough(0) === undefined ? 10 : 20);
      },
    );
  });

  it("a LABELED break out of the tail loop leaves a non-void function", async () => {
    await expectSameAsNode(
      `function labeledBreakOut(x: number): number {
         outer: while (true) {
           while (true) {
             if (x > 0) return 1;
             break outer;
           }
         }
       }
       export function main(): number {
         return labeledBreakOut(7);
       }`,
      () => {
        function labeledBreakOut(x: number): number {
          outer: while (true) {
            while (true) {
              if (x > 0) return 1;
              break outer;
            }
          }
          return undefined as unknown as number;
        }
        return labeledBreakOut(7);
      },
    );
  });

  it("a break bound by an INNER loop does not make the tail loop fall through", async () => {
    // The `break` binds the inner `while`, not the tail loop — so the tail loop
    // still never completes normally and the shape IS adoptable.
    await expectSameAsNode(
      `function nestedBreakStillInfinite(xs: number[]): number {
         let i = 0;
         while (true) {
           while (true) {
             break;
           }
           if (xs[i] > 0) return i;
           i = i + 1;
         }
       }
       export function main(): number {
         return nestedBreakStillInfinite([0, -1, 6]);
       }`,
      () => {
        function nestedBreakStillInfinite(xs: number[]): number {
          let i = 0;
          while (true) {
            while (true) {
              break;
            }
            if (xs[i] > 0) return i;
            i = i + 1;
          }
        }
        return nestedBreakStillInfinite([0, -1, 6]);
      },
    );
  });

  it("a break bound by a nested SWITCH does not make the tail loop fall through", async () => {
    // §14.9: an unlabeled `break` binds the innermost loop OR switch. Both of
    // these bind the switch, so the tail loop still never completes normally.
    await expectSameAsNode(
      `function switchBreakInLoop(xs: number[]): number {
         let i = 0;
         while (true) {
           switch (xs[i]) {
             case 1:
               break;
             default:
               break;
           }
           if (xs[i] > 2) return i;
           i = i + 1;
         }
       }
       export function main(): number {
         return switchBreakInLoop([1, 0, 9]);
       }`,
      () => {
        function switchBreakInLoop(xs: number[]): number {
          let i = 0;
          while (true) {
            switch (xs[i]) {
              case 1:
                break;
              default:
                break;
            }
            if (xs[i]! > 2) return i;
            i = i + 1;
          }
        }
        return switchBreakInLoop([1, 0, 9]);
      },
    );
  });

  it("a break inside a TRY still binds the tail loop", async () => {
    // A `try` is NOT a breakable statement, so this `break` crosses it and
    // binds the loop — the loop CAN fall out. This is
    // the sharpest nesting case: the break is two frames deep but still ours.
    await expectSameAsNode(
      `function breakOutOfTry(x: number): number {
         while (true) {
           try {
             if (x > 5) break;
           } catch (e) {
           }
           if (x > 0) return x;
           x = x + 1;
         }
       }
       export function main(): number {
         return breakOutOfTry(3);
       }`,
      () => {
        function breakOutOfTry(x: number): number {
          while (true) {
            try {
              if (x > 5) break;
            } catch {
              // no-op
            }
            if (x > 0) return x;
            x = x + 1;
          }
          return undefined as unknown as number;
        }
        return breakOutOfTry(3);
      },
    );
  });

  it("a break bound by a nested LABELED block does not make the tail loop fall through", async () => {
    await expectSameAsNode(
      `function labeledBlockBreak(xs: number[]): number {
         let i = 0;
         while (true) {
           inner: {
             if (xs[i] < 0) break inner;
             if (xs[i] > 0) return i;
           }
           i = i + 1;
         }
       }
       export function main(): number {
         return labeledBlockBreak([-5, 0, 4]);
       }`,
      () => {
        function labeledBlockBreak(xs: number[]): number {
          let i = 0;
          while (true) {
            // biome-ignore lint/suspicious/noConfusingLabels: a labeled BLOCK is the point — it binds the break so the tail loop still never completes normally
            inner: {
              if (xs[i] < 0) break inner;
              if (xs[i] > 0) return i;
            }
            i = i + 1;
          }
        }
        return labeledBlockBreak([-5, 0, 4]);
      },
    );
  });
});

// ---------------------------------------------------------------------------
// S2 — returns inside a finally-LESS try / catch
// ---------------------------------------------------------------------------

describe("#5165 S2 — early return out of a finally-LESS try/catch", () => {
  function safeDiv(a: number, b: number): number {
    try {
      if (b === 0) throw "div0";
    } catch {
      return 0;
    }
    return a / b;
  }
  const SAFE_DIV = `function safeDiv(a: number, b: number): number {
      try {
        if (b === 0) throw "div0";
      } catch (e) {
        return 0;
      }
      return a / b;
    }`;

  it("catch returns — NON-throwing execution", async () => {
    await expectSameAsNode(`${SAFE_DIV}\nexport function main(): number { return safeDiv(10, 2); }`, () =>
      safeDiv(10, 2),
    );
  });

  it("catch returns — THROWING execution", async () => {
    await expectSameAsNode(`${SAFE_DIV}\nexport function main(): number { return safeDiv(10, 0); }`, () =>
      safeDiv(10, 0),
    );
  });

  function tryReturns(a: number): number {
    try {
      if (a < 0) throw "neg";
      return a * 2;
    } catch {
      // fall out of the catch into the trailing return
    }
    return -1;
  }
  const TRY_RETURNS = `function tryReturns(a: number): number {
      try {
        if (a < 0) throw "neg";
        return a * 2;
      } catch (e) {
      }
      return -1;
    }`;

  it("try body returns — NON-throwing execution", async () => {
    await expectSameAsNode(`${TRY_RETURNS}\nexport function main(): number { return tryReturns(21); }`, () =>
      tryReturns(21),
    );
  });

  it("try body returns — THROWING execution takes the trailing return", async () => {
    await expectSameAsNode(`${TRY_RETURNS}\nexport function main(): number { return tryReturns(-3); }`, () =>
      tryReturns(-3),
    );
  });

  function bothReturn(a: number): number {
    try {
      if (a < 0) throw "neg";
      return a + 1;
    } catch {
      return 100;
    }
    // (the compiled source keeps an unreachable trailing `return -1;` here, to
    // prove the tail is the trailing return rather than the try itself)
  }
  const BOTH_RETURN = `function bothReturn(a: number): number {
      try {
        if (a < 0) throw "neg";
        return a + 1;
      } catch (e) {
        return 100;
      }
      return -1;
    }`;

  it("both arms return, with a trailing return — NON-throwing", async () => {
    await expectSameAsNode(`${BOTH_RETURN}\nexport function main(): number { return bothReturn(8); }`, () =>
      bothReturn(8),
    );
  });

  it("both arms return, with a trailing return — THROWING", async () => {
    await expectSameAsNode(`${BOTH_RETURN}\nexport function main(): number { return bothReturn(-8); }`, () =>
      bothReturn(-8),
    );
  });

  function firstBad(xs: number[]): number {
    for (let i = 0; i < xs.length; i = i + 1) {
      try {
        if (xs[i]! < 0) throw "neg";
      } catch {
        return i;
      }
    }
    return -1;
  }
  const TRY_IN_LOOP = `function firstBad(xs: number[]): number {
      for (let i = 0; i < xs.length; i = i + 1) {
        try {
          if (xs[i] < 0) throw "neg";
        } catch (e) {
          return i;
        }
      }
      return -1;
    }`;

  it("a finally-less try nested in a loop — THROWING execution returns from the catch", async () => {
    await expectSameAsNode(`${TRY_IN_LOOP}\nexport function main(): number { return firstBad([1, 2, -3, 4]); }`, () =>
      firstBad([1, 2, -3, 4]),
    );
  });

  it("a finally-less try nested in a loop — NON-throwing execution falls out", async () => {
    await expectSameAsNode(`${TRY_IN_LOOP}\nexport function main(): number { return firstBad([1, 2, 3]); }`, () =>
      firstBad([1, 2, 3]),
    );
  });
});

// ---------------------------------------------------------------------------
// S3 — a function ENDING in a try
// ---------------------------------------------------------------------------

describe("#5165 S3 — a function ENDING in a try", () => {
  function parseOrZero(xs: number[], i: number): number {
    try {
      if (xs[i]! < 0) throw "neg";
      return xs[i]!;
    } catch {
      return 0;
    }
  }
  const TAIL_TRY = `function parseOrZero(xs: number[], i: number): number {
      try {
        if (xs[i] < 0) throw "neg";
        return xs[i];
      } catch (e) {
        return 0;
      }
    }`;

  it("tail try/catch, both arms return — NON-throwing execution", async () => {
    await expectSameAsNode(`${TAIL_TRY}\nexport function main(): number { return parseOrZero([7, 8], 1); }`, () =>
      parseOrZero([7, 8], 1),
    );
  });

  it("tail try/catch, both arms return — THROWING execution", async () => {
    await expectSameAsNode(`${TAIL_TRY}\nexport function main(): number { return parseOrZero([7, -8], 1); }`, () =>
      parseOrZero([7, -8], 1),
    );
  });

  // `main` IS the void function under test, so its completion value is what
  // the tail arm's implicit-empty-return terminator produces: undefined.
  const voidTailTry = (input: number): string => `let state = 0;
     export function main(): void {
       try {
         if (${input} < 0) throw "neg";
         state = ${input};
       } catch (e) {
         state = -1;
       }
     }
     export function readState(): number {
       return state;
     }`;
  const voidTailTryOracle = (input: number) => (): unknown => {
    let state = 0;
    const run = (): void => {
      try {
        if (input < 0) throw "neg";
        state = input;
      } catch {
        state = -1;
      }
    };
    return [run() as unknown, state];
  };

  it("VOID tail try falls through to the implicit return — NON-throwing", async () => {
    await expectSameAsNode(voidTailTry(5), voidTailTryOracle(5));
  });

  it("VOID tail try falls through to the implicit return — THROWING", async () => {
    await expectSameAsNode(voidTailTry(-5), voidTailTryOracle(-5));
  });

  it("a non-void tail try that can fall out returns normally", async () => {
    // Neither arm terminates, so control reaches the (absent) implicit return.
    await expectSameAsNode(
      `function fallsOutOfTry(xs: number[], out: number[]): number {
         try {
           out[0] = xs[0];
         } catch (e) {
           out[0] = -1;
         }
       }
       export function main(): number {
         const out = [0];
         return fallsOutOfTry([3], out) === undefined ? out[0] : -2;
       }`,
      () => {
        function fallsOutOfTry(xs: number[], out: number[]): number {
          try {
            out[0] = xs[0]!;
          } catch {
            out[0] = -1;
          }
          return undefined as unknown as number;
        }
        const out = [0];
        return fallsOutOfTry([3], out) === undefined ? out[0] : -2;
      },
    );
  });
});

// ---------------------------------------------------------------------------
// S4 — returns crossing a finally
// ---------------------------------------------------------------------------

describe("#5165 — finally-crossing returns from structured IR (S4)", () => {
  it("return directly inside a try/finally", async () => {
    await expectSameAsNode(
      `function crossFinally(a: number, log: number[]): number {
         try {
           return a * 2;
         } finally {
           log[0] = 1;
         }
       }
       export function main(): number {
         const log = [0];
         return crossFinally(3, log) + log[0];
       }`,
      () => {
        function crossFinally(a: number, log: number[]): number {
          try {
            return a * 2;
          } finally {
            log[0] = 1;
          }
        }
        const log = [0];
        return crossFinally(3, log) + log[0]!;
      },
    );
  });

  it("catch returns while a finally is present", async () => {
    await expectSameAsNode(
      `function catchReturnWithFinally(a: number, log: number[]): number {
         try {
           if (a < 0) throw "neg";
         } catch (e) {
           return 0;
         } finally {
           log[0] = 1;
         }
         return a;
       }
       export function main(): number {
         const log = [0];
         return catchReturnWithFinally(-1, log) + log[0];
       }`,
      () => {
        function catchReturnWithFinally(a: number, log: number[]): number {
          try {
            if (a < 0) throw "neg";
          } catch {
            return 0;
          } finally {
            log[0] = 1;
          }
          return a;
        }
        const log = [0];
        return catchReturnWithFinally(-1, log) + log[0]!;
      },
    );
  });

  it("DEPTH: a finally-LESS try nested inside a finally-BEARING try can return", async () => {
    await expectSameAsNode(
      `function nestedBarrier(a: number, log: number[]): number {
         try {
           try {
             if (a < 0) throw "neg";
           } catch (e) {
             return 0;
           }
         } finally {
           log[0] = 1;
         }
         return a;
       }
       export function main(): number {
         const log = [0];
         return nestedBarrier(-1, log) + log[0];
       }`,
      () => {
        function nestedBarrier(a: number, log: number[]): number {
          try {
            try {
              if (a < 0) throw "neg";
            } catch {
              return 0;
            }
          } finally {
            log[0] = 1;
          }
          return a;
        }
        const log = [0];
        return nestedBarrier(-1, log) + log[0]!;
      },
    );
  });

  it("DEPTH: a finally-LESS try inside a for-of body returns", async () => {
    await expectSameAsNode(
      `function forOfTryReturn(xs: number[]): number {
         for (const x of xs) {
           try {
             if (x < 0) throw "neg";
           } catch (e) {
             return 0;
           }
         }
         return -1;
       }
       export function main(): number {
         return forOfTryReturn([1, -2]);
       }`,
      () => {
        function forOfTryReturn(xs: number[]): number {
          for (const x of xs) {
            try {
              if (x < 0) throw "neg";
            } catch {
              return 0;
            }
          }
          return -1;
        }
        return forOfTryReturn([1, -2]);
      },
    );
  });
});

describe("#5165 — generators ending in a loop or a try", () => {
  it("a generator ENDING in an infinite yield loop", async () => {
    const { main } = await js2Exports(`function* sequence(n: number): Generator<number> {
        let i = n;
        while (true) {
          yield i;
          i = i + 1;
        }
      }
      export function main(): number {
        const it = sequence(5);
        const first = it.next(), second = it.next(), third = it.next();
        return !first.done && first.value === 5 && !second.done && second.value === 6 &&
          !third.done && third.value === 7 ? 1 : 0;
      }`);
    expect(main!()).toBe(1);
  });

  it("a generator ENDING in a try whose arms all throw", async () => {
    const { main } = await js2Exports(`function* failing(): Generator<number> {
        try {
          throw "a";
        } catch (e) {
          throw "b";
        }
      }
      export function main(): number {
        try { failing().next(); }
        catch (e) { return e === "b" ? 1 : -1; }
        return 0;
      }`);
    expect(main!()).toBe(1);
  });
});

describe("#5165 — async functions ending in a loop or a try", () => {
  it("async function ENDING in a `while (true)` whose body returns", async () => {
    const { main } = await js2Exports(`export async function main(n: number): Promise<number> {
        let i = 0;
        while (true) {
          if (i >= n) return i;
          i = i + 1;
        }
      }`);
    expect(await main!(4)).toBe(4);
  });

  it("async function ENDING in a try whose arms both return — THROWING", async () => {
    const { main } = await js2Exports(`export async function main(n: number): Promise<number> {
        try {
          if (n < 0) throw "neg";
          return n;
        } catch (e) {
          return -1;
        }
      }`);
    expect(await main!(-7)).toBe(-1);
  });
});
