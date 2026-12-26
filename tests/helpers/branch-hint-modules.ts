// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8977, #9460) Small modules with branches, and the hints that a module has for them. */
import { expect } from "vitest";
import { createEmptyModule, type Instr, type WasmModule } from "../../src/ir/types.js";
import { emittedFunctionBodies } from "../../src/wasm/code-immediates.js";

export const i32 = { kind: "i32" } as const;
export const empty = { kind: "empty" } as const;
export const literal = (value: number): Instr => ({ op: "i32.const", value });
export const get: Instr = { op: "local.get", index: 0 };
export const work: Instr[] = [{ op: "nop" }];
export const call: Instr[] = [{ op: "call", funcIdx: 0 }];
export const trap: Instr[] = [{ op: "unreachable" }];
export const loop = (body: Instr[]): Instr => ({ op: "loop", blockType: empty, body });
export const goOn: Instr = { op: "br", depth: 1 };
export const when = (then: Instr[], otherwise?: Instr[]): Instr => ({
  op: "if",
  blockType: empty,
  then,
  ...(otherwise ? { else: otherwise } : {}),
});

/** Function 0 of the module (`leaf`, imported or not) is what an arm calls. `run` holds the branches under test. */
export function branchModule(body: Instr[], imported = false): WasmModule {
  const mod = createEmptyModule();
  mod.types.push({ kind: "func", params: [], results: [] }, { kind: "func", params: [i32], results: [i32] });
  mod.tags.push({ name: "error", typeIdx: 0 });
  mod.memories.push({ min: 1 });
  mod.globals.push({ name: "limit", type: i32, mutable: true, init: [literal(0)] });
  // Only an imported function takes a place in the numbering of functions.
  if (imported)
    mod.imports.push(
      { module: "host", name: "flag", desc: { kind: "global", type: i32, mutable: false } },
      { module: "host", name: "leaf", desc: { kind: "func", typeIdx: 0 } },
    );
  else mod.functions.push({ name: "leaf", typeIdx: 0, locals: [], exported: false, body: [] });
  mod.functions.push({ name: "run", typeIdx: 1, locals: [], exported: true, body: [...body, literal(7)] });
  mod.exports.push({ name: "run", desc: { kind: "func", index: 1 } });
  return mod;
}

const SECTION = "metadata.code.branch_hint";
/**
 * The section's rows as `[function, direction, direction, ...]`, each at the offset of an `if` or a `br_if`. Every number
 * of a small module fits in one byte.
 */
export function hintsOf(binary: Uint8Array) {
  const module = new WebAssembly.Module(binary as BufferSource);
  const [payload] = WebAssembly.Module.customSections(module, SECTION);
  if (!payload) return [];
  const bodies = [...emittedFunctionBodies(binary)];
  const imported = WebAssembly.Module.imports(module).filter(({ kind }) => kind === "function").length;
  const bytes = [...new Uint8Array(payload)];
  const next = () => bytes.shift()!;
  return Array.from({ length: next() }, () => {
    const index = next();
    const directions = Array.from({ length: next() }, () => {
      expect([0x04, 0x0d]).toContain(bodies[index - imported]![next()]);
      expect(next()).toBe(1); // size of the hint
      return next();
    });
    return [index, ...directions];
  });
}
