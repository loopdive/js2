import { describe, it, expect } from "vitest";
import { compileToWasm } from "./standalone-helpers.js";

describe("import.meta support", () => {
  it("typeof import.meta returns 'object'", async () => {
    const exports = await compileToWasm(`
      export function test(): number {
        if (typeof import.meta === "object") return 1;
        return 0;
      }
    `);
    expect(exports.test()).toBe(1);
  });

  it("import.meta is truthy", async () => {
    const exports = await compileToWasm(`
      export function test(): number {
        if (import.meta) return 1;
        return 0;
      }
    `);
    expect(exports.test()).toBe(1);
  });
});
