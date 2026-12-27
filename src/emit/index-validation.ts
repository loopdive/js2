// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { writeFileSync } from "node:fs";
import { readEnv } from "../env.js";
import type { TypeDef, WasmModule } from "../ir/types.js";
import type { LoweredInstr } from "../wasm/model/neutral-instructions.js";
import { indexPhysicalTypes } from "../wasm/physical/type-layout.js";
import { emitWat } from "./wat.js";

/**
 * #2043 — always-on emit-time index validation (the durable safety net for
 * the late-import index-shift class; instances #1809/#1839/#1602/#1886/
 * #1666/#1677/#2029).
 *
 * The failure mode: an index captured into a JS local before a deferred
 * `flushLateImportShifts`/`addUnionImports`/`addStringImports` shift goes
 * stale-low (off-by-`delta`), or a failed map lookup bakes `-1`/`undefined`
 * into an instruction. Stale-low used to surface as a silently-valid-but-
 * wrong index → `expected externref, found i32` deep inside wasmtime on a
 * random test262 shard; `-1` as the raw encoder's opaque
 * `u32 out of range: -1`. #2029 proved a separate funcref-only walker's
 * coverage was insufficient — its repro's poison was a `global.get -1`, a
 * space that walker never visited.
 *
 * Design: the checks live INLINE at the encoder sites that serialize each
 * index, not in a separate pre-walk. That gives (a) coverage by construction
 * — every ValType funnels through `encodeValType`, every instruction
 * immediate through `encodeInstr`, so a new emission site cannot dodge the
 * guard — and (b) near-zero cost: the encoder already dispatches per-op, so
 * each index pays only a null-check plus a range compare (a separate full
 * walk measured ~15% of emit time on the playground-examples corpus; inline
 * is <1%). `valCtx` is set only inside the complete-module emit entry points
 * (cleared in a finally); direct `encodeInstr` callers run unchecked.
 *
 * Spaces covered: functions (call/return_call/ref.func, element segments,
 * declaredFuncRefs, start, exports), types (function/import/tag signatures,
 * call_indirect/call_ref/struct/array immediates, block types, supertypes,
 * ValType ref/ref_null in params/results/locals/fields/globals), heap-type
 * s33 positions (ref.null/ref.cast/ref.cast_null/ref.test — negative
 * abstract heap-type codes are legal there, but `-1` never is: 0x7f is not a
 * heap type, and a `-1` heap type is always a failed lookup, see #1338),
 * globals, locals (against params+locals), exception tags (throw/try-catch/
 * exports), tables, struct field indices, and memory exports.
 *
 * Pure read-only validation — when it does not throw, the emitted bytes are
 * identical to an unvalidated emit. Sound by construction: every in-range
 * index is accepted, so it cannot reject a module the encoder would have
 * serialized into a structurally valid binary. Always-on since #2043; set
 * JS2WASM_SKIP_INDEX_VALIDATION=1 to bypass (escape hatch only).
 */
export interface EmitValidationCtx {
  numFuncs: number;
  numTypes: number;
  numGlobals: number;
  numTags: number;
  numTables: number;
  numMemories: number;
  /** Definitions in flattened Wasm type-index space, including explicit members. */
  flatTypes: TypeDef[];
  /** Human label for the structure currently being encoded. */
  where: string;
  /** params+locals of the function being encoded; -1 = unknown/const-expr context (skip local checks). */
  maxLocals: number;
}

export let valCtx: EmitValidationCtx | null = null;

/** Arm (a context) or disarm (`null`) the checks for one complete-module emit. */
export function setValidationCtx(ctx: EmitValidationCtx | null): void {
  valCtx = ctx;
}

export function makeValidationCtx(mod: WasmModule<LoweredInstr>): EmitValidationCtx {
  let numImportFuncs = 0;
  let numImportGlobals = 0;
  let numImportTags = 0;
  let numImportTables = 0;
  let numImportMemories = 0;
  for (const imp of mod.imports) {
    if (imp.desc.kind === "func") numImportFuncs++;
    else if (imp.desc.kind === "global") numImportGlobals++;
    else if (imp.desc.kind === "tag") numImportTags++;
    else if (imp.desc.kind === "table") numImportTables++;
    else if (imp.desc.kind === "memory") numImportMemories++;
  }
  const flatTypes = indexPhysicalTypes(mod.types).entries.map((entry) => entry.definition);
  const numTypes = flatTypes.length;
  const dumpTypesPath = readEnv("JS2WASM_DUMP_TYPES");
  if (dumpTypesPath) {
    const lines = flatTypes.map((t, i) => {
      const inner = t.kind === "sub" ? t.type : t;
      const name = (inner as { name?: string }).name ?? "";
      const detail = inner.kind === "struct" ? JSON.stringify(inner.fields.slice(0, 8)) : inner.kind;
      return `${i}\t${inner.kind}\t${name}\t${detail}`;
    });
    writeFileSync(dumpTypesPath, lines.join("\n"));
    const dumpWatFunctions = readEnv("JS2WASM_DUMP_WAT_FN");
    if (dumpWatFunctions) {
      writeFileSync(`${dumpTypesPath}.wat`, emitWat(mod, { onlyFunctions: new Set(dumpWatFunctions.split(",")) }));
    }
  }
  return {
    numFuncs: numImportFuncs + mod.functions.length,
    numTypes,
    numGlobals: numImportGlobals + mod.globals.length,
    numTags: numImportTags + mod.tags.length,
    numTables: numImportTables + mod.tables.length,
    numMemories: numImportMemories + (mod.memories ? mod.memories.length : 0),
    flatTypes,
    where: "module",
    maxLocals: -1,
  };
}

function failIndex(space: string, value: unknown, max: number): never {
  throw new RangeError(
    `Codegen error: ${space} index out of range — ${String(value)} ` +
      `(valid: [0, ${max})) at ${valCtx ? valCtx.where : "?"}. This is the late-import index-shift ` +
      `class (#2043): a captured index went stale across a deferred ` +
      `flushLateImportShifts/addUnionImports/addStringImports shift, or a map ` +
      `lookup failed and baked -1/undefined. Re-resolve the index by name ` +
      `AFTER the last shift, or make the producer refuse loudly.`,
  );
}

export function vIdx(space: string, value: number, max: number): void {
  if (!Number.isInteger(value) || value < 0 || value >= max) failIndex(space, value, max);
}

/**
 * s33 heap-type positions: non-negative values are concrete type indices;
 * negative values are abstract heap-type codes (eq=-19, any=-18, …), which
 * encode as a single signed-LEB byte, i.e. [-64, -2]. -1 is rejected even
 * though it is negative: 0x7f is not a heap type, and -1 is exactly the
 * failed-lookup poison value (#1338 "Unknown heap type -1").
 */
export function vHeapType(value: number): void {
  const max = (valCtx as EmitValidationCtx).numTypes;
  if (!Number.isInteger(value) || value >= max || value < -64 || value === -1) {
    failIndex("heap type", value, max);
  }
}

/**
 * Resolve a type index to its definition, unwrapping sub wrappers. Returns
 * undefined when unresolvable — callers skip the check, never false-fire.
 */
function resolveTypeDefAt(typeIdx: number): TypeDef | undefined {
  const types = (valCtx as EmitValidationCtx).flatTypes;
  if (!types || typeIdx < 0 || typeIdx >= types.length) return undefined;
  let t: TypeDef | undefined = types[typeIdx];
  while (t && t.kind === "sub") t = t.type;
  return t;
}

/** Resolved param count of a function's signature, or -1 when unresolvable. */
export function resolveParamCount(typeIdx: number): number {
  const sig = resolveTypeDefAt(typeIdx);
  return sig && sig.kind === "func" ? sig.params.length : -1;
}

/** A bounded index is not necessarily a function signature. */
export function vSignature(typeIdx: number): void {
  vIdx("type", typeIdx, (valCtx as EmitValidationCtx).numTypes);
  const type = resolveTypeDefAt(typeIdx);
  if (!type || type.kind !== "func") throw new Error(`type ${typeIdx} is not a function signature`);
}

/** struct.get/struct.set: type bound check + field bound check when the struct resolves. */
export function vStructField(typeIdx: number, fieldIdx: number, op: string): void {
  vIdx("type", typeIdx, (valCtx as EmitValidationCtx).numTypes);
  const td = resolveTypeDefAt(typeIdx);
  if (td && td.kind === "struct" && (!Number.isInteger(fieldIdx) || fieldIdx < 0 || fieldIdx >= td.fields.length)) {
    const saved = (valCtx as EmitValidationCtx).where;
    (valCtx as EmitValidationCtx).where = `${saved} (${op} on type ${typeIdx})`;
    try {
      failIndex("struct field", fieldIdx, td.fields.length);
    } finally {
      (valCtx as EmitValidationCtx).where = saved;
    }
  }
}
