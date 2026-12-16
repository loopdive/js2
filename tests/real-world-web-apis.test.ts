import { describe, expect, it } from "vitest";
import { compileValid, hostImportNames } from "./real-world-helpers.js";

/**
 * Real-world browser / Web-platform APIs.
 *
 * These globals (`fetch`, `URL`, `TextEncoder`, `crypto`, timers, the DOM…)
 * are not part of the ECMAScript spec, so test262 never touches them. Real
 * apps use them constantly. The compiler lowers each to a host-import at the
 * Wasm boundary; these tests pin down that the lowering produces a valid
 * module and requests the expected `env.*` import.
 */
describe("real-world: Web APIs", () => {
  it("lowers timers to host imports", async () => {
    const result = await compileValid(`
      export function schedule(): void {
        setTimeout(() => {
          console.log("tick");
        }, 100);
      }
    `);
    expect(hostImportNames(result)).toContain("__timer_set_timeout");
  });

  it("compiles TextEncoder().encode()", async () => {
    await compileValid(`
      export function byteLength(s: string): number {
        return new TextEncoder().encode(s).length;
      }
    `);
  });

  it("compiles URL parsing", async () => {
    await compileValid(`
      export function hostname(u: string): string {
        return new URL(u).hostname;
      }
    `);
  });

  it("compiles a Headers map", async () => {
    await compileValid(`
      export function header(name: string, value: string): string | null {
        const h = new Headers();
        h.set(name, value);
        return h.get(name);
      }
    `);
  });
});
