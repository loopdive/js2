// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { BlockType, Instr } from "../ir/types.js";
import { WasmEncoder } from "./encoder.js";
import {
  bodyRecording,
  fIdx,
  gIdx,
  heapTypeImmediate,
  indexImmediate,
  type BodyRecordingContext,
} from "./index-resolution.js";
import { valCtx, vHeapType, vIdx, vSignature, vStructField } from "./index-validation.js";
import { writeOpcode } from "./opcode-tables.js";
import { GC, OP, RELOC, SIMD, TYPE } from "./opcodes.js";
import { encodeValType } from "./type-encoding.js";

/**
 * Per-function cache for instruction arrays that have more than one physical
 * parent in the IR graph. The cache is armed only by `emitBinary`: source-map
 * emission must visit every occurrence so its offsets retain their historical
 * behaviour. Keeping this state per function is also correctness-critical:
 * encoding an array performs the inline local-index checks against the current
 * function frame, so bytes validated for one function must never be reused in
 * another function with a different parameter/local count.
 */
interface InstrArrayEmitCache {
  shared: Set<Instr[]>;
  bytes: WeakMap<Instr[], Uint8Array>;
  encoding: WeakSet<Instr[]>;
  remainingUses: Map<Instr[], number>;
}

let instrArrayEmitCache: InstrArrayEmitCache | null = null;
/** Arm the shared-array cache for one function body; `null` disarms it. */
export function setInstrArrayEmitCache(cache: InstrArrayEmitCache | null): void {
  instrArrayEmitCache = cache;
}

function encodeInstrWithSourceMap(instr: Instr, enc: WasmEncoder, recording: BodyRecordingContext): void {
  if (instr.sourcePos) recording.entries.push({ instrOffset: enc.length, sourcePos: instr.sourcePos });
  encodeInstr(instr, enc);
}

function encodeBlockType(bt: BlockType, enc: WasmEncoder): void {
  switch (bt.kind) {
    case "empty":
      enc.byte(0x40);
      break;
    case "val":
      encodeValType(bt.type, enc);
      break;
    case "type":
      if (valCtx) {
        vIdx("block type", bt.typeIdx, valCtx.numTypes);
        vSignature(bt.typeIdx);
      }
      heapTypeImmediate(enc, bt.typeIdx);
      break;
  }
}

/**
 * Count physical incoming edges without expanding a shared DAG. Only arrays
 * with multiple parents need retained bytes; ordinary tree nodes keep the
 * direct encoder path and avoid cache allocation/copy overhead.
 */
export function makeInstrArrayEmitCache(root: Instr[]): InstrArrayEmitCache {
  const parentCounts = new Map<Instr[], number>();
  parentCounts.set(root, 1);
  const visited = new Set<Instr[]>();
  const pending = [root];
  const recordChild = (child: Instr[]): void => {
    parentCounts.set(child, (parentCounts.get(child) ?? 0) + 1);
    if (!visited.has(child)) pending.push(child);
  };

  while (pending.length > 0) {
    const instrs = pending.pop()!;
    if (visited.has(instrs)) continue;
    visited.add(instrs);

    for (const instr of instrs) {
      switch (instr.op) {
        case "block":
        case "loop":
        case "try_table":
          recordChild(instr.body);
          break;
        case "if":
          recordChild(instr.then);
          if (instr.else && instr.else.length > 0) recordChild(instr.else);
          break;
        case "try":
          recordChild(instr.body);
          for (const clause of instr.catches) recordChild(clause.body);
          if (instr.catchAll) recordChild(instr.catchAll);
          break;
      }
    }
  }

  const shared = new Set<Instr[]>();
  const remainingUses = new Map<Instr[], number>();
  for (const [instrs, count] of parentCounts) {
    if (count > 1) {
      shared.add(instrs);
      remainingUses.set(instrs, count);
    }
  }
  return { shared, bytes: new WeakMap(), encoding: new WeakSet(), remainingUses };
}

function finishInstrArrayUse(cache: InstrArrayEmitCache, instrs: Instr[]): void {
  const remaining = (cache.remainingUses.get(instrs) ?? 1) - 1;
  if (remaining > 0) {
    cache.remainingUses.set(instrs, remaining);
    return;
  }
  cache.remainingUses.delete(instrs);
  cache.bytes.delete(instrs);
}

/** Encode one instruction array, reusing bytes only for shared DAG nodes. */
export function encodeInstrArray(instrs: Instr[], enc: WasmEncoder): void {
  const recording = bodyRecording;
  if (recording?.encoder === enc) {
    if (recording.activeArrays.has(instrs))
      throw new Error("Codegen error: cyclic instruction-array graph cannot be emitted");
    recording.activeArrays.add(instrs);
    try {
      for (const instr of instrs) encodeInstrWithSourceMap(instr, enc, recording);
    } finally {
      recording.activeArrays.delete(instrs);
    }
    return;
  }
  const cache = instrArrayEmitCache;
  if (!cache || !cache.shared.has(instrs)) {
    for (const instr of instrs) encodeInstr(instr, enc);
    return;
  }

  const cached = cache.bytes.get(instrs);
  if (cached) {
    enc.bytes(cached);
    finishInstrArrayUse(cache, instrs);
    return;
  }

  if (cache.encoding.has(instrs)) {
    throw new Error("Codegen error: cyclic instruction-array graph cannot be emitted");
  }

  cache.encoding.add(instrs);
  try {
    const child = new WasmEncoder();
    for (const instr of instrs) encodeInstr(instr, child);
    const bytes = child.finish();
    cache.bytes.set(instrs, bytes);
    enc.bytes(bytes);
    finishInstrArrayUse(cache, instrs);
  } finally {
    cache.encoding.delete(instrs);
  }
}

/** `call`, `return_call`, `ref.func`: an opcode and a function index. */
function encodeFunctionOperand(opcode: number, funcIdx: number, enc: WasmEncoder): void {
  const target = fIdx(funcIdx);
  if (valCtx) vIdx("function", target, valCtx.numFuncs);
  enc.byte(opcode);
  indexImmediate(enc, RELOC.R_WASM_FUNCTION_INDEX_LEB, target);
}

/** `local.get`, `local.set`, `local.tee`: an opcode and a local index. */
function encodeLocalOperand(opcode: number, instr: { op: string; index: number }, enc: WasmEncoder): void {
  // (#4134) name the opcode: a local breach needs the SITE, not just the frame.
  if (valCtx && valCtx.maxLocals >= 0) vIdx(`local (${instr.op})`, instr.index, valCtx.maxLocals);
  enc.byte(opcode);
  enc.u32(instr.index);
}

/** `global.get`, `global.set`: an opcode and a global index. */
function encodeGlobalOperand(opcode: number, index: number, enc: WasmEncoder): void {
  const g = gIdx(index);
  if (valCtx) vIdx("global", g, valCtx.numGlobals);
  enc.byte(opcode);
  indexImmediate(enc, RELOC.R_WASM_GLOBAL_INDEX_LEB, g);
}

/** Encode one instruction: its opcode, then its immediates. */
export function encodeInstr(instr: Instr, enc: WasmEncoder): void {
  switch (instr.op) {
    case "block":
    case "loop":
      writeOpcode(enc, instr.op);
      encodeBlockType(instr.blockType, enc);
      encodeInstrArray(instr.body, enc);
      enc.byte(OP.end);
      break;
    case "if": {
      enc.byte(OP.if);
      encodeBlockType(instr.blockType, enc);
      encodeInstrArray(instr.then, enc);
      const hasElse = instr.else && instr.else.length > 0;
      const needsElse = hasElse || instr.blockType.kind === "val";
      if (needsElse) {
        enc.byte(OP.else);
        if (hasElse) {
          encodeInstrArray(instr.else!, enc);
        } else {
          // Valued if with no else — emit unreachable to satisfy validator
          enc.byte(OP.unreachable);
        }
      }
      enc.byte(OP.end);
      break;
    }
    case "br":
      enc.byte(OP.br);
      enc.u32(instr.depth);
      break;
    case "br_if":
      enc.byte(OP.br_if);
      enc.u32(instr.depth);
      break;
    case "rethrow":
      enc.byte(OP.rethrow);
      enc.u32(instr.depth);
      break;
    case "call":
      encodeFunctionOperand(OP.call, instr.funcIdx, enc);
      break;
    case "return_call":
      encodeFunctionOperand(OP.return_call, instr.funcIdx, enc);
      break;
    case "ref.func":
      encodeFunctionOperand(OP.ref_func, instr.funcIdx, enc);
      break;
    case "call_indirect":
      if (valCtx) {
        vSignature(instr.typeIdx);
        vIdx("table", instr.tableIdx, valCtx.numTables);
      }
      enc.byte(OP.call_indirect);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.typeIdx);
      enc.u32(instr.tableIdx);
      break;
    case "local.get":
      encodeLocalOperand(OP.local_get, instr, enc);
      break;
    case "local.set":
      encodeLocalOperand(OP.local_set, instr, enc);
      break;
    case "local.tee":
      encodeLocalOperand(OP.local_tee, instr, enc);
      break;
    case "global.get":
      encodeGlobalOperand(OP.global_get, instr.index, enc);
      break;
    case "global.set":
      encodeGlobalOperand(OP.global_set, instr.index, enc);
      break;
    case "i32.const":
      enc.byte(OP.i32_const);
      enc.i32(instr.value);
      break;
    case "i64.const":
      enc.byte(OP.i64_const);
      enc.i64(instr.value);
      break;
    case "f64.const":
      enc.byte(OP.f64_const);
      enc.f64(instr.value);
      break;
    case "f32.const":
      enc.byte(OP.f32_const);
      enc.f32(instr.value);
      break;
    case "ref.null":
      if (valCtx) vHeapType(instr.typeIdx);
      enc.byte(OP.ref_null);
      heapTypeImmediate(enc, instr.typeIdx);
      break;
    case "ref.cast":
    case "ref.cast_null":
    case "ref.test":
      if (valCtx) vHeapType(instr.typeIdx);
      writeOpcode(enc, instr.op);
      heapTypeImmediate(enc, instr.typeIdx);
      break;
    case "struct.new":
    case "array.new":
    case "array.new_default":
    case "array.get":
    case "array.get_s":
    case "array.get_u":
    case "array.set":
    case "array.fill":
      if (valCtx) vIdx("type", instr.typeIdx, valCtx.numTypes);
      writeOpcode(enc, instr.op);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.typeIdx);
      break;
    case "struct.get":
      if (valCtx) vStructField(instr.typeIdx, instr.fieldIdx, "struct.get");
      enc.byte(GC.prefix);
      enc.byte(GC.struct_get);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.typeIdx);
      enc.u32(instr.fieldIdx);
      break;
    case "struct.set":
      if (valCtx) vStructField(instr.typeIdx, instr.fieldIdx, "struct.set");
      enc.byte(GC.prefix);
      enc.byte(GC.struct_set);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.typeIdx);
      enc.u32(instr.fieldIdx);
      break;
    case "array.new_fixed":
      if (valCtx) vIdx("type", instr.typeIdx, valCtx.numTypes);
      enc.byte(GC.prefix);
      enc.byte(GC.array_new_fixed);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.typeIdx);
      enc.u32(instr.length);
      break;
    case "array.copy":
      if (valCtx) {
        vIdx("type", instr.dstTypeIdx, valCtx.numTypes);
        vIdx("type", instr.srcTypeIdx, valCtx.numTypes);
      }
      enc.byte(GC.prefix);
      enc.byte(GC.array_copy);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.dstTypeIdx);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.srcTypeIdx);
      break;
    case "call_ref":
    case "return_call_ref":
      if (valCtx) vSignature(instr.typeIdx);
      writeOpcode(enc, instr.op);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.typeIdx);
      break;
    case "memory.init":
      enc.byte(OP.misc_prefix);
      enc.u32(0x08);
      enc.u32(instr.dataIdx);
      enc.byte(0x00); // memory index
      break;
    case "data.drop":
      enc.byte(OP.misc_prefix);
      enc.u32(0x09);
      enc.u32(instr.dataIdx);
      break;
    case "throw":
      if (valCtx) vIdx("exception tag", instr.tagIdx, valCtx.numTags);
      enc.byte(OP.throw);
      indexImmediate(enc, RELOC.R_WASM_TAG_INDEX_LEB, instr.tagIdx);
      break;
    case "try_table": {
      enc.byte(OP.try_table);
      encodeBlockType(instr.blockType, enc);
      enc.u32(instr.catches.length);
      for (const clause of instr.catches) {
        switch (clause.kind) {
          case "catch":
          case "catch_ref":
            enc.byte(clause.kind === "catch" ? 0x00 : 0x01);
            if (clause.tagIdx === undefined) throw new Error(`try_table ${clause.kind} is missing a tag index`);
            if (valCtx) vIdx("exception tag", clause.tagIdx, valCtx.numTags);
            indexImmediate(enc, RELOC.R_WASM_TAG_INDEX_LEB, clause.tagIdx);
            enc.u32(clause.depth);
            break;
          case "catch_all":
          case "catch_all_ref":
            enc.byte(clause.kind === "catch_all" ? 0x02 : 0x03);
            enc.u32(clause.depth);
            break;
        }
      }
      encodeInstrArray(instr.body, enc);
      enc.byte(OP.end);
      break;
    }
    case "try": {
      enc.byte(OP.try);
      encodeBlockType(instr.blockType, enc);
      encodeInstrArray(instr.body, enc);
      // Encode catch clauses (catch $tag)
      for (const c of instr.catches) {
        if (valCtx) vIdx("exception tag", c.tagIdx, valCtx.numTags);
        enc.byte(OP.catch);
        indexImmediate(enc, RELOC.R_WASM_TAG_INDEX_LEB, c.tagIdx);
        encodeInstrArray(c.body, enc);
      }
      // Encode catch_all clause
      if (instr.catchAll) {
        enc.byte(OP.catch_all);
        encodeInstrArray(instr.catchAll, enc);
      }
      enc.byte(OP.end);
      break;
    }
    case "i32.load":
    case "i32.load8_u":
    case "i32.load8_s":
    case "i32.load16_u":
    case "i32.store":
    case "i64.load":
    case "i64.store":
    case "i32.store8":
    case "i32.store16":
    case "f64.load":
    case "f64.store":
    case "f32.load":
    case "f32.store":
    case "v128.load":
    case "v128.store":
    case "v128.load8_splat":
    case "v128.load16_splat":
    case "v128.load32_splat":
    case "v128.load64_splat":
    case "v128.load32_zero":
    case "v128.load64_zero":
      writeOpcode(enc, instr.op);
      enc.u32(instr.align);
      enc.u32(instr.offset);
      break;
    case "v128.const":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.v128_const);
      enc.v128(instr.bytes);
      break;
    case "i8x16.extract_lane_s":
    case "i8x16.extract_lane_u":
    case "i8x16.replace_lane":
    case "i16x8.extract_lane_s":
    case "i16x8.extract_lane_u":
    case "i16x8.replace_lane":
    case "i32x4.extract_lane":
    case "i32x4.replace_lane":
    case "i64x2.extract_lane":
    case "i64x2.replace_lane":
    case "f32x4.extract_lane":
    case "f32x4.replace_lane":
    case "f64x2.extract_lane":
    case "f64x2.replace_lane":
      writeOpcode(enc, instr.op);
      enc.byte(instr.lane);
      break;
    case "i8x16.shuffle":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i8x16_shuffle);
      for (const lane of instr.lanes) enc.byte(lane);
      break;
    case "br_table":
      // #2952 slice 4 — 0x0e, vec(labelidx) targets + default labelidx.
      // (Was a payload-less stub that failed loud, #1939.)
      enc.byte(OP.br_table);
      enc.u32(instr.targets.length);
      for (const t of instr.targets) enc.u32(t);
      enc.u32(instr.defaultDepth);
      break;
    default:
      // Everything left is an opcode without immediates; an op missing from the tables fails to compile here.
      writeOpcode(enc, instr.op);
  }
}
