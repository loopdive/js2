// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { type BlockType, SOURCE_POS } from "../wasm/model/instructions.js";
import type { LoweredInstr } from "../wasm/model/neutral-instructions.js";
import { type EncodedCode, WasmEncoder } from "./encoder.js";
import { bodyRecording, heapTypeImmediate, type BodyRecordingContext } from "./index-resolution.js";
import { valCtx, vIdx, vSignature } from "./index-validation.js";
import { OP, SIMD } from "./opcodes.js";
import { writeFlatInstr, writeTag } from "./operands.js";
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
  shared: Set<LoweredInstr[]>;
  code: WeakMap<LoweredInstr[], EncodedCode>;
  encoding: WeakSet<LoweredInstr[]>;
  remainingUses: Map<LoweredInstr[], number>;
}

let instrArrayEmitCache: InstrArrayEmitCache | null = null;
/** Arm the shared-array cache for one function body; `null` disarms it. */
export function setInstrArrayEmitCache(cache: InstrArrayEmitCache | null): void {
  instrArrayEmitCache = cache;
}

/**
 * Encodes `instrs` and records where the source position changes. An instruction without a position belongs to the one
 * before it, or to the instruction around it.
 */
function encodePositionedInstrs(instrs: LoweredInstr[], enc: WasmEncoder, recording: BodyRecordingContext): void {
  let position = recording.position;
  for (const instr of instrs) {
    position = instr[SOURCE_POS] ?? position;
    if (recording.entries.length === 0 || recording.entries.at(-1)!.sourcePos !== position)
      recording.entries.push({ instrOffset: enc.length, sourcePos: position });
    recording.position = position;
    encodeInstr(instr, enc);
  }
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
export function makeInstrArrayEmitCache(root: LoweredInstr[]): InstrArrayEmitCache {
  const parentCounts = new Map<LoweredInstr[], number>();
  parentCounts.set(root, 1);
  const visited = new Set<LoweredInstr[]>();
  const pending = [root];
  const recordChild = (child: LoweredInstr[]): void => {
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

  const shared = new Set<LoweredInstr[]>();
  const remainingUses = new Map<LoweredInstr[], number>();
  for (const [instrs, count] of parentCounts) {
    if (count > 1) {
      shared.add(instrs);
      remainingUses.set(instrs, count);
    }
  }
  return { shared, code: new WeakMap(), encoding: new WeakSet(), remainingUses };
}

function finishInstrArrayUse(cache: InstrArrayEmitCache, instrs: LoweredInstr[]): void {
  const remaining = (cache.remainingUses.get(instrs) ?? 1) - 1;
  if (remaining > 0) {
    cache.remainingUses.set(instrs, remaining);
    return;
  }
  cache.remainingUses.delete(instrs);
  cache.code.delete(instrs);
}

/** Encode one instruction array, reusing bytes only for shared DAG nodes. */
export function encodeInstrArray(instrs: LoweredInstr[], enc: WasmEncoder): void {
  const recording = bodyRecording;
  if (recording?.encoder === enc) {
    if (recording.activeArrays.has(instrs))
      throw new Error("Codegen error: cyclic instruction-array graph cannot be emitted");
    recording.activeArrays.add(instrs);
    const enclosing = recording.position;
    try {
      encodePositionedInstrs(instrs, enc, recording);
    } finally {
      recording.position = enclosing;
      recording.activeArrays.delete(instrs);
    }
    return;
  }
  const cache = instrArrayEmitCache;
  if (!cache || !cache.shared.has(instrs)) {
    for (const instr of instrs) encodeInstr(instr, enc);
    return;
  }

  const cached = cache.code.get(instrs);
  if (cached) {
    enc.code(cached);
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
    const code = { bytes: child.finish(), branchHints: child.branchHints };
    cache.code.set(instrs, code);
    enc.code(code);
    finishInstrArrayUse(cache, instrs);
  } finally {
    cache.encoding.delete(instrs);
  }
}

/** Encode one instruction: its opcode, then its immediates. */
export function encodeInstr(instr: LoweredInstr, enc: WasmEncoder): void {
  switch (instr.op) {
    case "block":
    case "loop":
      enc.byte(OP[instr.op]);
      encodeBlockType(instr.blockType, enc);
      encodeInstrArray(instr.body, enc);
      enc.byte(OP.end);
      break;
    case "if": {
      if (instr.rare) enc.branchHints.push({ offset: enc.length, usually: instr.rare === "else" ? 1 : 0 });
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
            writeTag(clause.tagIdx, enc, instr);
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
        enc.byte(OP.catch);
        writeTag(c.tagIdx, enc, instr);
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
    case "memory.init":
      enc.byte(OP.misc_prefix);
      enc.u32(0x08);
      enc.u32(instr.dataIdx);
      enc.byte(0x00); // memory index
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
      writeFlatInstr(instr, enc);
  }
}
