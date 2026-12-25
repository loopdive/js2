// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9403) V8 inlines less when fewer than half of a module's functions are small: it takes that as a sign that the
// toolchain inlined already (`InliningTree::BudgetScaleFactor` in V8's src/wasm/inlining-tree.h). Binaryen does inline
// the small ones, but only V8 knows which of the other calls run often. Functions that nobody calls restore the share.

import { emittedFunctionBodies } from "../wasm/code-immediates.js";
import { WasmEncoder } from "./encoder.js";
import { OP, SECTION } from "./opcodes.js";
import { joinVectors, MODULE_HEADER_LENGTH, readSections, readU32 } from "./wasm-sections.js";

/** V8 calls a function small when its body has fewer bytes. */
const SMALL_BODY = 50;
/** Without locals, and valid for every type. */
const UNCALLED_BODY = Uint8Array.of(0, OP.unreachable, OP.end);
const UNCALLED_ENTRY = Uint8Array.of(UNCALLED_BODY.length, ...UNCALLED_BODY);

/** Whether a function is one of those that {@link withFullInliningBudget} adds. */
export const isUncalledBody = (body: Uint8Array): boolean =>
  body.length === UNCALLED_BODY.length && body.every((byte, i) => byte === UNCALLED_BODY[i]);

/**
 * `binary` with functions that nobody calls, behind all others, so that half of its functions are small. The code of the
 * others begins `moved` bytes later.
 */
export function withFullInliningBudget(binary: Uint8Array): { readonly binary: Uint8Array; readonly moved: number } {
  const bodies = [...emittedFunctionBodies(binary)];
  const missing = bodies.length - 2 * bodies.filter(({ length }) => length < SMALL_BODY).length;
  if (missing <= 0) return { binary, moved: 0 };
  const entries = (entry: Uint8Array): Uint8Array => {
    const vector = new WasmEncoder();
    vector.u32(missing);
    for (let i = 0; i < missing; i++) vector.bytes(entry);
    return vector.finish();
  };
  const out = new WasmEncoder();
  out.bytes(binary.subarray(0, MODULE_HEADER_LENGTH));
  for (const { id, content } of readSections(binary, "the optimized module"))
    out.section(id, (section) => {
      if (id === SECTION.function) joinVectors(content, entries(firstEntry(content)), section);
      else if (id === SECTION.code) joinVectors(content, entries(UNCALLED_ENTRY), section);
      else section.bytes(content);
    });
  const enlarged = out.finish();
  return { binary: enlarged, moved: enlarged.length - binary.length - missing * UNCALLED_ENTRY.length };
}

/** The type of the first function. */
function firstEntry(functions: Uint8Array): Uint8Array {
  const first = readU32(functions, 0, "function section").next;
  return functions.subarray(first, readU32(functions, first, "function type").next);
}
