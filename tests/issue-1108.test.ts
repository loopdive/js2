import { describe, expect, it } from "vitest";
import { compile } from "../src/index.ts";

describe("Issue #1108: export default <variable> initialized by call expression", () => {
  it("should not duplicate exports when variable is already exported", async () => {
    const src = `
      export function createFn(): () => number { return () => 42; }
      var fn = createFn();
      export default fn;
    `;
    const r = await compile(src, { fileName: "test.ts" });
    expect(r.success).toBe(true);
    // Count "default" exports — should be exactly 1
    const defaultExports = (r.wat.match(/\(export "default"/g) || []).length;
    expect(defaultExports).toBe(1);
  });
});
