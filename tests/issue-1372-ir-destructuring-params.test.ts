/**
 * Tests for issue #1372: IR support for destructuring params.
 *
 * Before: the IR selector rejected any function with a destructuring
 * binding-pattern param with reason `param-shape-rejected`, blocking the
 * IR claim path for very common typed numeric code like
 * `function dot({ x, y }: Vec2, …): number`.
 *
 * Fix: relax the selector to accept identifier-leaf, no-default, no-rest,
 * no-nested binding patterns (object & array). The lowerer synthesizes a
 * single `__pattern_param_<idx>` SSA param and emits a destructuring
 * preamble (object.get / class.get / vec.get per leaf) so the user body
 * sees each leaf identifier as a regular local. Wider patterns fall back
 * with the new `destructuring-param-complex` reason for telemetry.
 */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildImports } from "../src/runtime.js";

async function runTest(src: string): Promise<unknown> {
  const r = await compile(src, { fileName: "test.ts" });
  if (!r.success) throw new Error(`compile failed: ${r.errors[0]?.message}`);
  const imports = buildImports(r.imports, undefined, r.stringPool);
  const { instance } = await WebAssembly.instantiate(r.binary, imports);
  return (instance.exports as Record<string, () => unknown>).test!();
}

describe("issue #1372: IR destructuring params", () => {
  it("object pattern with renaming — `{ a: x, b: y }` works", async () => {
    const src = `
class Point { a: number; b: number; constructor(a: number, b: number) { this.a = a; this.b = b; } }
function diff({ a: x, b: y }: Point): number { return x - y; }
export function test(): number { return diff(new Point(7, 3)) === 4 ? 1 : 0; }
`;
    expect(await runTest(src)).toBe(1);
  });
});
