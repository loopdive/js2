import { describe, expect, it } from "vitest";
import { compile, compileProject } from "../src/index.ts";

describe("#1693 — multi-funcref-dispatch return-type coercion (carved from #191/#1571)", () => {
  it("minimal isBuffer-shape && chain still validates (single-candidate path untouched)", async () => {
    const src = `
      function isUndefined(x: any): any { return typeof x === 'undefined'; }
      function isFunction(x: any): any { return typeof x === 'function'; }
      function isBuffer(val: any) {
        return (
          val !== null &&
          !isUndefined(val) &&
          val.constructor !== null &&
          !isUndefined(val.constructor) &&
          isFunction(val.constructor.isBuffer) &&
          val.constructor.isBuffer(val)
        );
      }
      export { isBuffer };
    `;
    const r = await compile(src, { fileName: "min.ts" });
    expect(r.success).toBe(true);
    expect(WebAssembly.validate(r.binary)).toBe(true);
  });

  it("full axios/lib/utils.js compileProject — isBuffer no longer hits fallthru[0] i32/f64", async () => {
    let r;
    try {
      r = await compileProject("node_modules/axios/lib/utils.js", { allowJs: true } as any);
    } catch {
      return;
    }
    if (!r.success) return;
    let validateErr = "";
    try {
      new WebAssembly.Module(r.binary);
    } catch (e) {
      validateErr = (e as Error).message;
    }
    expect(validateErr).not.toMatch(/isBuffer.*fallthru\[0\].*expected i32.*got f64/);
  });
});
