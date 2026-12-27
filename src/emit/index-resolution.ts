// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { SourcePos } from "../ir/types.js";
import type { LoweredInstr } from "../wasm/model/neutral-instructions.js";
import type { WasmEncoder } from "./encoder.js";
import { RELOC } from "./opcodes.js";
import type { ModuleLayout } from "./resolve-layout.js";

/** The relocation kinds a code-section index immediate can carry. */
export type CodeRelocationType =
  | typeof RELOC.R_WASM_FUNCTION_INDEX_LEB
  | typeof RELOC.R_WASM_GLOBAL_INDEX_LEB
  | typeof RELOC.R_WASM_TAG_INDEX_LEB
  | typeof RELOC.R_WASM_TYPE_INDEX_LEB;

/** One relocatable index immediate of the code section; `offset` is relative to the section payload. */
export interface CodeRelocation {
  type: CodeRelocationType;
  offset: number;
  /** Final index in the operand's own space (function, global, tag or type). */
  index: number;
}

/** Section-relative relocations of a relocatable emit (#8082); armed with `layout`, null otherwise. */
export let relocationSink: CodeRelocation[] | null = null;

// ---------------------------------------------------------------------------
// #1916/#2710 — handle→final-index resolution seam.
//
// `layout` is armed per complete-module emit (same lifecycle as `valCtx`) and
// dereferenced by `fIdx`/`gIdx` at every seam where a function or
// global reference becomes bytes: `call`, `return_call`, `ref.func`,
// `global.{get,set}`, export descriptors, element-segment function lists,
// `declaredFuncRefs`, and the start section. When unarmed (direct
// `encodeInstr` callers), handles pass through raw.
//
// IDENTITY PHASE: `resolveLayout` is the identity map (handles == live
// indices), so this seam is byte-neutral (proven by
// `scripts/prove-emit-identity.mjs`). The flip to real permutation happens in
// `resolve-layout.ts` ONLY — see the preconditions documented there.
// ---------------------------------------------------------------------------
export let layout: ModuleLayout | null = null;

/** Resolve a function handle to its final function-index-space position. */
export function fIdx(h: number): number {
  return layout ? layout.func(h) : h;
}

/** Resolve a global handle to its final global-index-space position. */
export function gIdx(h: number): number {
  return layout ? layout.global(h) : h;
}

/** Arm the layout and relocation sink for one complete-module emit; `null` disarms both. */
export function setIndexResolution(armed: { layout: ModuleLayout; relocations: CodeRelocation[] | null } | null): void {
  layout = armed ? armed.layout : null;
  relocationSink = armed ? armed.relocations : null;
}

export interface BodyRecordingContext {
  readonly encoder: WasmEncoder;
  /** Where the source position changes; `undefined` for code that comes from no source. */
  readonly entries: { instrOffset: number; sourcePos: SourcePos | undefined }[];
  /** The position of the instruction whose nested code is being encoded. */
  position?: SourcePos;
  readonly activeArrays: Set<LoweredInstr[]>;
  /** Body-relative relocations; present only for relocatable emission. */
  readonly relocations: CodeRelocation[] | undefined;
}
// Scoped to the actual function-body encoder; ordinary cached emission has no recorder.
export let bodyRecording: BodyRecordingContext | undefined;

/** Enter or leave the recording scope of one function body. */
export function setBodyRecording(recording: BodyRecordingContext | undefined): void {
  bodyRecording = recording;
}

/** The relocation sink of a relocatable emission, when `enc` is the body being recorded. */
function relocationsFor(enc: WasmEncoder): CodeRelocation[] | undefined {
  return bodyRecording?.encoder === enc ? bodyRecording.relocations : undefined;
}

/** A function, global, tag or type index immediate (unsigned LEB). */
export function indexImmediate(enc: WasmEncoder, type: CodeRelocationType, index: number): void {
  const relocations = relocationsFor(enc);
  if (!relocations) {
    enc.u32(index);
    return;
  }
  relocations.push({ type, offset: enc.length, index });
  enc.u32Padded(index);
}

/**
 * An s33 type immediate (a heap type, or a block type's signature index): only a
 * concrete (non-negative) type index is relocatable.
 */
export function heapTypeImmediate(enc: WasmEncoder, typeIdx: number): void {
  // A padded unsigned LEB of a type index below 2^28 is also its valid s33 encoding.
  if (typeIdx >= 0 && relocationsFor(enc)) indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, typeIdx);
  else enc.i32(typeIdx);
}
