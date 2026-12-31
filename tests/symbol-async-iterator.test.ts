import { describe, it, expect } from "vitest";
import { compileToWasm } from "./equivalence/helpers.js";

async function run(source: string, fn: string, args: unknown[] = []): Promise<unknown> {
  const exports = await compileToWasm(source);
  return exports[fn]!(...args);
}

describe("Symbol.asyncIterator support (#612)", () => {
  it("for await...of with let binding", async () => {
    const src = `
      async function countItems(arr: number[]): Promise<number> {
        let count = 0;
        for await (let item of arr) {
          count += 1;
        }
        return count;
      }
      export function main(): Promise<number> {
        return countItems([10, 20, 30]);
      }
    `;
    expect(await run(src, "main")).toBe(3);
  });

  it("for await...of with accumulation", async () => {
    const src = `
      async function product(arr: number[]): Promise<number> {
        let result = 1;
        for await (const x of arr) {
          result *= x;
        }
        return result;
      }
      export function main(): Promise<number> {
        return product([2, 3, 5]);
      }
    `;
    expect(await run(src, "main")).toBe(30);
  });
});
