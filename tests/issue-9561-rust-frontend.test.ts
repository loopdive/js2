// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9561) Rust programs on the shared IR. What rustc makes of `shapes.rs` is stored, so that this part needs no Rust.
 * The others run where the toolchain of `scripts/run-rust.mts` is built; the expected texts are those of rustc's own
 * programs: `rustc -O --target wasm32-wasip1 -Cpanic=abort <name>.rs`.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { compileRust } from "../src/compiler/rust-program.js";
import type { RustProgram } from "../packages/frontend-rust/src/mir.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FIXTURES = join(ROOT, "tests/fixtures/rust");
const stored = (): RustProgram =>
  JSON.parse(brotliDecompressSync(readFileSync(join(FIXTURES, "shapes.json.br"))).toString());

interface Shapes {
  _start(): void;
  shapes(size: number): number;
  queens(size: number): number;
  machine(seed: bigint): bigint;
  element(index: number): number;
  polls(rounds: number): number;
  misplaced(depth: number): number;
  discriminant(which: number): number;
}

async function instantiate(program: RustProgram): Promise<Shapes> {
  const { instance } = await WebAssembly.instantiate(compileRust(program, "shapes.rs") as BufferSource, {});
  const exports = instance.exports as unknown as Shapes;
  exports._start();
  return exports;
}

describe("#9561 a stored program", () => {
  it("calculates what rustc's program calculates", async () => {
    const { shapes, queens, machine, element } = await instantiate(stored());
    expect(shapes(2.5)).toBe(36.00995408493621);
    expect(queens(8)).toBe(92);
    expect(machine(123456789n)).toBe(45724736250571563n);
    expect(element(2)).toBe(4);
  });

  it("goes on with a function that waited, and aligns its variables", async () => {
    const { polls, misplaced } = await instantiate(stored());
    expect(polls(5)).toBe(7010);
    expect(misplaced(6)).toBe(0);
  });

  it("stops at an index outside of the list", async () => {
    const { element } = await instantiate(stored());
    expect(() => element(5)).toThrow(WebAssembly.RuntimeError);
  });

  it("compiles a library that needs no memory", async () => {
    const module = compileRust({ ...stored(), exports: [], data: [] }, "empty.rs");
    const { instance } = await WebAssembly.instantiate(module as BufferSource, {});
    expect(Object.keys(instance.exports)).toEqual(["_start"]);
  });

  it("reads a discriminant of 128 bits, also where None is one of its unused numbers", async () => {
    const { discriminant } = await instantiate(stored());
    expect([0, 1, 2].map(discriminant)).toEqual([1, 100, -1]);
  });

  it("refuses an exported function that is called as the memory is", () => {
    const program = stored();
    const exports = [{ ...program.exports[0]!, name: "memory" }];
    expect(() => compileRust({ ...program, exports }, "shapes.rs")).toThrow(/memory: .*not supported/);
  });

  it("refuses a function that is not in Rust, with its name", () => {
    const program = stored();
    const { body, ...declaration } = program.functions[program.exports[0]!.function]!;
    const signature = { parameters: body!.locals.slice(1, 2), result: body!.locals[0]! };
    const missing = { ...declaration, signature, extern: { module: "sensors", name: "read_sensor" } };
    const functions = program.functions.with(program.exports[0]!.function, missing as RustProgram["functions"][number]);
    expect(() => compileRust({ ...program, functions }, "shapes.rs")).toThrow(/read_sensor.*not supported/);
  });
});

const toolchain = process.env.JS2_RUST_TOOLCHAIN ?? join(ROOT, "node_modules/.cache/js2-rust");

describe.skipIf(!existsSync(join(toolchain, "js2-rust-mir")))("#9561 programs with the standard library", () => {
  it.each(["language", "numbers", "corners"])("%s.rs prints what rustc's program prints", (name) => {
    const source = join(FIXTURES, `${name}.rs`);
    const { status, stdout } = spawnSync("node", ["--import", "tsx", "scripts/run-rust.mts", source], {
      cwd: ROOT,
      encoding: "utf8",
    });
    expect({ status, stdout }).toEqual({ status: 0, stdout: readFileSync(join(FIXTURES, `${name}.txt`), "utf8") });
  });
});
