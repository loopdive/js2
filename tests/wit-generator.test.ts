// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { generateWit, type WitGeneratorOptions } from "../src/index.js";

const witOf = (source: string, options?: WitGeneratorOptions) =>
  generateWit(analyzeSource(source, "input.ts"), options);

describe("WIT generator", () => {
  it("generates WIT for exported functions with primitive types", () => {
    const wit = witOf(`
      export function add(a: number, b: number): number {
        return a + b;
      }
      export function greet(name: string): string {
        return "Hello, " + name;
      }
      export function isEven(n: number): boolean {
        return n % 2 === 0;
      }
      export function doWork(): void {}
      `);

    // Should have package declaration
    expect(wit).toContain("package js2wasm:input;");
    // Should have world
    expect(wit).toContain("world module {");

    // Should map number -> f64
    expect(wit).toContain("export add: func(a: f64, b: f64) -> f64;");
    // Should map string -> string
    expect(wit).toContain("export greet: func(name: string) -> string;");
    // Should map boolean -> bool
    expect(wit).toContain("export is-even: func(n: f64) -> bool;");
    // void return -> no return type
    expect(wit).toContain("export do-work: func();");
  });

  it("generates WIT records from exported interfaces", () => {
    const wit = witOf(`
      export interface Point {
        x: number;
        y: number;
      }
      export function distance(a: Point, b: Point): number {
        return Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2);
      }
      `);

    // Should generate a record for Point
    expect(wit).toContain("record point {");
    expect(wit).toContain("x: f64,");
    expect(wit).toContain("y: f64,");

    // Function should reference the record type
    expect(wit).toContain("export distance: func(a: point, b: point) -> f64;");
  });

  it("generates WIT records from exported type aliases", () => {
    const wit = witOf(`
      export type Config = {
        width: number;
        height: number;
        title: string;
      };
      export function createWindow(config: Config): boolean {
        return true;
      }
      `);

    // Should generate a record for Config
    expect(wit).toContain("record config {");
    expect(wit).toContain("width: f64,");
    expect(wit).toContain("height: f64,");
    expect(wit).toContain("title: string,");
  });

  it("maps array types to list<T>", () => {
    const wit = witOf(`
      export function sum(nums: number[]): number {
        let total = 0;
        for (let i = 0; i < nums.length; i++) total += nums[i];
        return total;
      }
      export function concat(strs: string[]): string {
        return strs.join("");
      }
      `);

    expect(wit).toContain("export sum: func(nums: list<f64>) -> f64;");
    expect(wit).toContain("export concat: func(strs: list<string>) -> string;");
  });

  it("maps nullable types to option<T>", () => {
    const wit = witOf(`
      export function find(id: number): string | null {
        return null;
      }
      `);

    expect(wit).toContain("export find: func(id: f64) -> option<string>;");
  });

  it("uses camelCase to kebab-case conversion", () => {
    const wit = witOf(`
      export function getUserName(userId: number): string {
        return "test";
      }
      `);

    expect(wit).toContain("export get-user-name: func(user-id: f64) -> string;");
  });

  it("supports custom package and world names", () => {
    const wit = witOf(
      `
      export function hello(): string { return "hi"; }
      `,
      { packageName: "myorg:mypackage", worldName: "my-world" },
    );

    expect(wit).toContain("package myorg:mypackage;");
    expect(wit).toContain("world my-world {");
  });

  it("skips non-exported functions", () => {
    const wit = witOf(
      `
      function helper(): number { return 42; }
      export function main(): number { return helper(); }
      `,
    );

    // Should only include exported function
    expect(wit).toContain("export main: func() -> f64;");
    // Should not include helper
    expect(wit).not.toContain("helper");
  });
});
