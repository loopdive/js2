import { describe, it } from "vitest";
import { assertEquivalent } from "./standalone-helpers.js";

describe("unary +/- on empty string (#374)", () => {
  it("unary plus on empty string produces 0", async () => {
    await assertEquivalent(
      `
      export function test(): number {
        return +"";
      }
      `,
      [{ fn: "test", args: [] }],
    );
  });

  it("unary minus on empty string produces -0", async () => {
    await assertEquivalent(
      `
      export function test(): number {
        const x: number = -("" as any);
        // 1/x gives -Infinity for -0
        return 1 / x;
      }
      `,
      [{ fn: "test", args: [] }],
    );
  });

  it("unary plus on numeric string", async () => {
    await assertEquivalent(
      `
      export function test(): number {
        return +"42";
      }
      `,
      [{ fn: "test", args: [] }],
    );
  });

  it("unary minus on numeric string", async () => {
    await assertEquivalent(
      `
      export function test(): number {
        return -("42" as any);
      }
      `,
      [{ fn: "test", args: [] }],
    );
  });
});

describe("unary minus static resolution (#374)", () => {
  it("unary minus on null produces -0", async () => {
    await assertEquivalent(
      `
      export function test(): number {
        const x: number = -(null as any);
        return 1 / x;
      }
      `,
      [{ fn: "test", args: [] }],
    );
  });

  it("unary minus on true produces -1", async () => {
    await assertEquivalent(
      `
      export function test(): number {
        return -(true as any);
      }
      `,
      [{ fn: "test", args: [] }],
    );
  });

  it("unary minus on false produces -0", async () => {
    await assertEquivalent(
      `
      export function test(): number {
        const x: number = -(false as any);
        return 1 / x;
      }
      `,
      [{ fn: "test", args: [] }],
    );
  });
});

describe("named function expression reassignment (#374)", () => {
  it("name binding is read-only inside function body", async () => {
    // Module code is strict, so the assignment throws.
    await assertEquivalent(
      `export function test(): string {
        var f = function g(): number {
          (g as any) = 5;
          return 1;
        };
        try { f(); } catch (e: any) { return e.name; }
        return "no error";
      }`,
      [{ fn: "test", args: [] }],
    );
  });
});
