import { describe, it, expect } from "vitest";
import { compileAndRunTestSyncSetExports as compileAndRun } from "./helpers/compile.js";

describe("#1442 — String.prototype methods: ToString on receiver", () => {
  describe("Boolean primitive receivers (the main regression)", () => {
    it("String.prototype.trim.call(true) === 'true'", async () => {
      // Without `__box_boolean` routing, `true` was boxed as `Number(1)` and
      // the result was `"1"` instead of `"true"`.
      const r = await compileAndRun(`
        export function test(): number {
          const r = String.prototype.trim.call(true);
          return r === "true" ? 1 : 0;
        }
      `);
      expect(r).toBe(1);
    });

    it("String.prototype.trim.call(false) === 'false'", async () => {
      const r = await compileAndRun(`
        export function test(): number {
          const r = String.prototype.trim.call(false);
          return r === "false" ? 1 : 0;
        }
      `);
      expect(r).toBe(1);
    });

    it("String.prototype.toLowerCase.call(true) === 'true'", async () => {
      const r = await compileAndRun(`
        export function test(): number {
          const r = String.prototype.toLowerCase.call(true);
          return r === "true" ? 1 : 0;
        }
      `);
      expect(r).toBe(1);
    });

    it("String.prototype.charAt.call(true, 0) === 't'", async () => {
      const r = await compileAndRun(`
        export function test(): number {
          const r = String.prototype.charAt.call(true, 0);
          return r === "t" ? 1 : 0;
        }
      `);
      expect(r).toBe(1);
    });
  });

  describe("Number primitive receivers", () => {
    it("String.prototype.trim.call(-Infinity) === '-Infinity'", async () => {
      const r = await compileAndRun(`
        export function test(): number {
          const r = String.prototype.trim.call(-Infinity);
          return r === "-Infinity" ? 1 : 0;
        }
      `);
      expect(r).toBe(1);
    });

    it("String.prototype.indexOf.call(123, '2') === 1", async () => {
      const r = await compileAndRun(`
        export function test(): number {
          return String.prototype.indexOf.call(123, "2");
        }
      `);
      expect(r).toBe(1);
    });
  });

  describe("Null / undefined receivers (RequireObjectCoercible)", () => {
    it("String.prototype.charAt.call(null) throws TypeError", async () => {
      const r = await compileAndRun(`
        export function test(): number {
          try {
            String.prototype.charAt.call(null);
            return 0;
          } catch (e: any) {
            return e instanceof TypeError ? 1 : 0;
          }
        }
      `);
      expect(r).toBe(1);
    });

    it("String.prototype.trim.call(undefined) throws TypeError", async () => {
      const r = await compileAndRun(`
        export function test(): number {
          try {
            String.prototype.trim.call(undefined);
            return 0;
          } catch (e: any) {
            return e instanceof TypeError ? 1 : 0;
          }
        }
      `);
      expect(r).toBe(1);
    });
  });

  describe("Wrapper object receivers", () => {
    it("String.prototype.trim.call(new Boolean(true)) === 'true'", async () => {
      const r = await compileAndRun(`
        export function test(): number {
          const r = String.prototype.trim.call(new Boolean(true));
          return r === "true" ? 1 : 0;
        }
      `);
      expect(r).toBe(1);
    });

    it("String.prototype.indexOf.call(new Number(123), '2') === 1", async () => {
      const r = await compileAndRun(`
        export function test(): number {
          return String.prototype.indexOf.call(new Number(123), "2");
        }
      `);
      expect(r).toBe(1);
    });
  });
});
