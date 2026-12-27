import { describe, it, expect } from "vitest";
import { compile } from "../src/index.js";

describe(".d.ts generation", () => {
  it("generates export interface for simple functions", async () => {
    const result = await compile(`
      export function add(a: number, b: number): number {
        return a + b;
      }
      export function isEven(n: number): boolean {
        return n === 0;
      }
    `);
    expect(result.success).toBe(true);
    expect(result.dts).toContain("export declare function add(a: number, b: number): number;");
    expect(result.dts).toContain("export declare function isEven(n: number): boolean;");
  });

  it("generates import interface", async () => {
    const result = await compile(`
      export function main(): void {
        console.log(42);
        console.log(true);
      }
    `);
    expect(result.success).toBe(true);
    expect(result.dts).toContain("export declare function main(): void;");
  });

  it("maps non-primitive types to any in exports", async () => {
    const result = await compile(`
      interface Camera { left: number }
      export function update(camera: Camera): void {
        camera.left = -10;
      }
    `);
    expect(result.success).toBe(true);
    expect(result.dts).toContain("camera: any");
  });

  it("is empty on compilation failure", async () => {
    const result = await compile(`this is not valid typescript {{{`);
    expect(result.success).toBe(false);
    expect(result.dts).toBe("");
  });
});
