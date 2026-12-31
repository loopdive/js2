import { describe, it, expect } from "vitest";
import { compile } from "../src/index.js";

describe("safe mode", () => {
  describe("non-safe mode unaffected", () => {
    it("dangerous patterns compile without safe mode", async () => {
      const result = await compile(
        `declare const document: any;\ndeclare class Element { innerHTML: string; __proto__: number; }\nexport function test(): number { return 1; }`,
      );
      // Should compile (may have type errors but not safe mode errors)
      expect(result.errors.every((e) => !e.message.includes("Safe mode"))).toBe(true);
    });
  });
});
