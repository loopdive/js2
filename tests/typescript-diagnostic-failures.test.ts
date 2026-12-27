import { describe, expect, it } from "vitest";
import { compile, compileMulti, createIncrementalCompiler } from "../src/index.ts";

describe("TypeScript incompatibility diagnostics", () => {
  it("fails compilation on TS2322 assignment mismatches", async () => {
    const result = await compile(
      `
        export function main(): number {
          const value: number = "hello";
          return value;
        }
      `,
      { fileName: "test.ts", checkTypes: true },
    );

    expect(result.success).toBe(false);
    expect(result.errors.some((error) => error.code === 2322 && error.severity === "error")).toBe(true);
  });

  it("fails compilation on TS2345 argument mismatches", async () => {
    const result = await compile(
      `
        function takesNumber(value: number): number {
          return value;
        }

        export function main(): number {
          return takesNumber("hello");
        }
      `,
      { fileName: "test.ts", checkTypes: true },
    );

    expect(result.success).toBe(false);
    expect(result.errors.some((error) => error.code === 2345 && error.severity === "error")).toBe(true);
  });

  it("fails multi-file compilation on hard TS type mismatches", async () => {
    const result = await compileMulti(
      {
        "./main.ts": `
          import { takesNumber } from "./dep";

          export function main(): number {
            return takesNumber("hello");
          }
        `,
        "./dep.ts": `
          export function takesNumber(value: number): number {
            return value;
          }
        `,
      },
      "./main.ts",
      { fileName: "main.ts", checkTypes: true },
    );

    expect(result.success).toBe(false);
    expect(result.errors.some((error) => error.code === 2345 && error.severity === "error")).toBe(true);
  });

  it("fails incremental compilation on hard TS type mismatches", async () => {
    const compiler = createIncrementalCompiler({ fileName: "test.ts", checkTypes: true });
    try {
      const result = await compiler.compile(`
        export function main(): number {
          const value: number = "hello";
          return value;
        }
      `);

      expect(result.success).toBe(false);
      expect(result.errors.some((error) => error.code === 2322 && error.severity === "error")).toBe(true);
    } finally {
      compiler.dispose();
    }
  });
});
