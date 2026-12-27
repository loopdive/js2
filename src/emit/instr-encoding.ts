// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { BlockType } from "../wasm/model/instructions.js";
import { opNumber } from "../wasm/physical/operation-numbers.js";
import type { LoweredInstr } from "../wasm/model/neutral-instructions.js";
import type { WasmEncoder } from "./encoder.js";
import { bodyRecording, heapTypeImmediate } from "./index-resolution.js";
import { valCtx, vIdx, vSignature } from "./index-validation.js";
import { OP, SIMD } from "./opcodes.js";
import { encodingOf, writeOperation, writeTag } from "./operands.js";
import { PackedCode } from "../wasm/physical/packed-code.js";
import { encodeValType } from "./type-encoding.js";

/** Where the bytes of a list are, and the hints for its branches. */
interface Written {
  readonly from: number;
  readonly to: number;
  readonly firstHint: number;
  readonly endHint: number;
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
 * Writes the code of one function. A list that several instructions share is encoded once and then copied. That holds
 * for one function alone, because the checks of its locals are part of encoding it, and not for a recorded one: that
 * needs the offset of every occurrence.
 */
export class CodeWriter {
  readonly #code: PackedCode;
  readonly #enc: WasmEncoder;
  readonly #written = new Map<number, Written>();

  constructor(code: PackedCode, enc: WasmEncoder) {
    this.#code = code;
    this.#enc = enc;
  }

  write(list: number): void {
    const enc = this.#enc;
    const recording = bodyRecording;
    if (recording?.encoder === enc) {
      const enclosing = recording.position;
      this.#writeRows(list, (row) => {
        const position = this.#code.position(row) ?? recording.position;
        if (recording.entries.length === 0 || recording.entries.at(-1)!.sourcePos !== position)
          recording.entries.push({ instrOffset: enc.length, sourcePos: position });
        recording.position = position;
      });
      recording.position = enclosing;
      return;
    }
    const known = this.#written.get(list);
    if (known) {
      enc.repeat(known);
      return;
    }
    const [from, firstHint] = [enc.length, enc.branchHints.length];
    this.#writeRows(list);
    this.#written.set(list, { from, to: enc.length, firstHint, endHint: enc.branchHints.length });
  }

  /** Calls `before` for each row that begins. An instruction without a position belongs to the one before it, or to the
   * instruction around it. */
  #writeRows(list: number, before?: (row: number) => void): void {
    const code = this.#code;
    const enc = this.#enc;
    const end = code.end(list);
    for (let row = code.start(list); row < end; row++) {
      before?.(row);
      const kept = code.kept(row);
      if (kept) {
        const write = (at: number) => this.write(kept.nested[at]!);
        encodeKept(kept.instr, { write, isEmpty: (at) => code.isEmpty(kept.nested[at]!) }, enc);
      } else writeOperation(encodingOf(code.op[row]!), (at) => code.operand(row, at), enc);
    }
  }
}

/** Encode one instruction: its opcode, then its immediates. */
export function encodeInstr(instr: LoweredInstr, enc: WasmEncoder): void {
  const code = new PackedCode(false, "gc", 1);
  new CodeWriter(code, enc).write(code.pack([instr]));
}

/** The lists of an instruction, in the order of `walkChildren`. */
interface NestedLists {
  write(at: number): void;
  isEmpty(at: number): boolean;
}

/** Encodes an instruction that its row does not hold, from its fixed part. */
function encodeKept(instr: LoweredInstr, nested: NestedLists, enc: WasmEncoder): void {
  switch (instr.op) {
    case "block":
    case "loop":
      enc.byte(OP[instr.op]);
      encodeBlockType(instr.blockType, enc);
      nested.write(0);
      enc.byte(OP.end);
      break;
    case "if": {
      if (instr.rare) enc.branchHints.push({ offset: enc.length, usually: instr.rare === "else" ? 1 : 0 });
      enc.byte(OP.if);
      encodeBlockType(instr.blockType, enc);
      nested.write(0);
      const hasElse = instr.else && !nested.isEmpty(1);
      const needsElse = hasElse || instr.blockType.kind === "val";
      if (needsElse) {
        enc.byte(OP.else);
        if (hasElse) {
          nested.write(1);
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
            writeTag(clause.tagIdx, enc);
            enc.u32(clause.depth);
            break;
          case "catch_all":
          case "catch_all_ref":
            enc.byte(clause.kind === "catch_all" ? 0x02 : 0x03);
            enc.u32(clause.depth);
            break;
        }
      }
      nested.write(0);
      enc.byte(OP.end);
      break;
    }
    case "try": {
      enc.byte(OP.try);
      encodeBlockType(instr.blockType, enc);
      nested.write(0);
      // Encode catch clauses (catch $tag)
      for (const [at, { tagIdx }] of instr.catches.entries()) {
        enc.byte(OP.catch);
        writeTag(tagIdx, enc);
        nested.write(1 + at);
      }
      // Encode catch_all clause
      if (instr.catchAll) {
        enc.byte(OP.catch_all);
        nested.write(1 + instr.catches.length);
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
    default: {
      const encoding = encodingOf(opNumber(instr.op));
      const values = instr as unknown as Record<string, unknown>;
      writeOperation(encoding, (at) => values[encoding.operands[at]!.field], enc);
    }
  }
}
