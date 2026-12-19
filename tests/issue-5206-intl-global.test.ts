import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

/**
 * (#5206) `Intl` is an ambient NAMESPACE that once lowered to `ref.null.extern`;
 * the host lane fixed it by reading the host global. That lane and its cases
 * left main with the JS host mode (#8057, branch js-host-mode). What stays:
 * standalone/WASI have no `Intl`, so a global reference is a compile error
 * (#6986), while a user binding named `Intl` is not the global and compiles.
 */
describe("#5206 — the `Intl` global", () => {
  it("lets a user binding shadow the ambient namespace", async () => {
    const result = await compile(
      `
        const shadow: any = { DateTimeFormat: "shadowed" };
        export function test(): string {
          const Intl: any = shadow;
          return String(Intl.DateTimeFormat);
        }
      `,
      { fileName: "issue-5206-shadow.ts" },
    );
    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  });

  it("keeps standalone and WASI host-free (no `__get_globalThis` import)", async () => {
    // Standalone/WASI have no host Intl; the fix is host-lane only and must
    // not introduce a host import there. (#6986) Since there is no Intl to read
    // either, the reference is a compile error naming the accelerator.
    const source = `export function test(): string { return typeof (Intl as any); }`;
    for (const target of ["standalone", "wasi"] as const) {
      const result = await compile(source, { fileName: "issue-5206.ts", target });
      expect(result.success).toBe(false);
      expect(result.errors.map((e) => e.message).join("\n")).toContain("--host-accelerator intl");
      expect(result.imports.map((i) => i.name)).not.toContain("__get_globalThis");
    }
  });
});
