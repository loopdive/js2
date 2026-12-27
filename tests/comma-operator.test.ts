// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

async function expectBoth(source: string, expected: number): Promise<void> {
  expect(await bothAnswers(source, "test")).toEqual({ js2: expected, node: expected });
}

describe("comma operator", () => {
  it("returns the right-hand value", async () => {
    await expectBoth(`export function test(): number { return (1, 2); }`, 2);
  });

  it("evaluates left side for side effects", async () => {
    await expectBoth(
      `
      export function test(): number {
        let x: number = 0;
        x = (x = 5, x + 10);
        return x;
      }
    `,
      15,
    );
  });

  it("chains multiple comma operators", async () => {
    await expectBoth(`export function test(): number { return (1, 2, 3); }`, 3);
  });

  it("works inside a for-loop update expression", async () => {
    await expectBoth(
      `
      export function test(): number {
        let a: number = 0;
        let b: number = 0;
        for (let i: number = 0; i < 5; i = i + 1, a = a + 1) {
          b = b + 2;
        }
        return a + b;
      }
    `,
      15,
    );
  });

  it("works with different types on left and right", async () => {
    await expectBoth(
      `
      export function test(): number {
        let x: number = 42;
        return (x = 10, x + 1);
      }
    `,
      11,
    );
  });
});
