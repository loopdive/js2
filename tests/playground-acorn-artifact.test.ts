import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

import { wrapExports } from "../src/runtime.js";
import { diffAst } from "./dogfood/ast-diff.mjs";
import { setupAcorn } from "./dogfood/setup-acorn.mjs";

// The playground's AST explorer parses with acorn COMPILED TO WASM by this
// compiler, loaded from committed artifacts under website/public/acorn/.
//
// Those artifacts are built by hand (`pnpm run build:acorn-wasm`, about a
// minute and a multi-GB heap), so nothing regenerates them on a normal CI run.
// This test does not check freshness; it checks that what IS committed loads
// and parses the way the panel does it: instantiate without imports, then
// `wrapExports`, without which `parse` answers an opaque handle.
//
// node-acorn from the same pinned tarball is the oracle, so any divergence is a
// compiler bug rather than a version difference.

const ACORN_DIR = path.resolve("website/public/acorn");
const WASM_PATH = path.join(ACORN_DIR, "acorn.wasm");
const META_PATH = path.join(ACORN_DIR, "meta.json");

const PARSE_OPTIONS = { ecmaVersion: 2022, sourceType: "module" as const };

// Deliberately spans several node families the explorer renders differently:
// declarations, a class with a private field, arrow + template + destructuring.
const SAMPLE = `export class Counter {
  #n = 0;
  inc(by = 1) { this.#n += by; return this.#n; }
}
const squares = [1, 2, 3].map((x) => x ** 2);
for (const [k, v] of Object.entries({ a: 1 })) console.log(\`\${k}=\${v}\`);
`;

async function loadCompiledAcorn() {
  const { instance } = await WebAssembly.instantiate(readFileSync(WASM_PATH));
  return wrapExports(instance) as { parse: (src: string, opts: typeof PARSE_OPTIONS) => any };
}

describe("playground AST explorer — committed acorn.wasm artifact", () => {
  it("ships both files the panel fetches", () => {
    expect(existsSync(WASM_PATH), `${WASM_PATH} missing — run pnpm run build:acorn-wasm`).toBe(true);
    expect(existsSync(META_PATH)).toBe(true);

    const meta = JSON.parse(readFileSync(META_PATH, "utf-8"));
    const pin = JSON.parse(readFileSync("tests/dogfood/acorn-pin.json", "utf-8"));
    // A meta.json naming a different acorn than the pin means the artifact was
    // built from a source the oracle below no longer matches.
    expect(meta.acornVersion).toBe(pin.version);
    expect(meta.wasmBytes).toBe(readFileSync(WASM_PATH).length);
  });

  it("instantiates and parses, matching node-acorn on the same input", async () => {
    const compiled = await loadCompiledAcorn();
    expect(typeof compiled.parse).toBe("function");

    const ast = compiled.parse(SAMPLE, PARSE_OPTIONS);
    expect(ast.type).toBe("Program");
    // Ranges drive the panel's click-to-select; a node without them is useless
    // there even if the tree shape is right.
    expect(typeof ast.body[0].start).toBe("number");
    expect(typeof ast.body[0].end).toBe("number");

    const { entryModulePath } = setupAcorn();
    const oracle = await import(entryModulePath);
    const { divergences } = diffAst(oracle.parse(SAMPLE, PARSE_OPTIONS), ast, {
      // Uncapped: a capped "equal" hides exactly the divergences worth seeing.
      maxDivergences: 100000,
    });
    expect(divergences).toEqual([]);
  }, 120_000);

  it("reports a parse error the way acorn does", async () => {
    const compiled = await loadCompiledAcorn();
    expect(() => compiled.parse("function (", PARSE_OPTIONS)).toThrow(
      expect.objectContaining({ name: "SyntaxError", message: "Unexpected token (1:9)", pos: 9 }),
    );
  }, 120_000);
});
