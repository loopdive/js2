// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A spec-table walker over a code section payload that reports every function,
 * global, tag and concrete type index immediate with its offset and LEB width.
 * It is written from the binary format's opcode tables, not from
 * `src/emit/binary.ts`, so object tests can check relocation completeness
 * against an independent decode (#8082). Unknown instructions fail closed.
 */

export type ImmediateKind = "func" | "global" | "tag" | "type";

export interface CodeImmediate {
  kind: ImmediateKind;
  /** Offset of the LEB within the code section payload. */
  offset: number;
  width: number;
  value: number;
  /** Whether it is a signed LEB: a type index where a value type or a block type can stand. */
  signed?: true;
}

export class Reader {
  pos = 0;
  constructor(readonly bytes: Uint8Array) {}
  byte(): number {
    if (this.pos >= this.bytes.length) throw new Error("code section truncated");
    return this.bytes[this.pos++]!;
  }
  u32(): number {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      const b = this.byte();
      if (shift === 28 && b > 15) throw new Error("invalid Wasm u32");
      value += (b & 0x7f) * 2 ** shift;
      if ((b & 0x80) === 0) return value;
    }
  }
  /** Signed LEB (s32/s33/s64); the value is exact only below 2^53. */
  sleb(): number {
    let value = 0;
    let shift = 0;
    let b: number;
    do {
      b = this.byte();
      value += (b & 0x7f) * 2 ** shift;
      shift += 7;
    } while (b & 0x80);
    return b & 0x40 ? value - 2 ** shift : value;
  }
  blob(): Uint8Array {
    const size = this.u32(),
      start = this.pos;
    this.skip(size);
    return this.bytes.subarray(start, this.pos);
  }
  skip(n: number): void {
    if (n > this.bytes.length - this.pos) throw new Error("truncated Wasm section");
    this.pos += n;
  }
}

/** Bodies start at the locals vector and exclude their encoded size. */
export function* emittedFunctionBodies(binary: Uint8Array): IterableIterator<Uint8Array> {
  const sections = new Reader(binary);
  sections.skip(8);
  while (sections.pos < binary.length) {
    const id = sections.byte();
    const payload = sections.blob();
    if (id !== 10) continue;
    const code = new Reader(payload);
    for (let count = code.u32(); count > 0; count--) yield code.blob();
    if (code.pos !== payload.length) throw new Error("Invalid Wasm code section length");
    return;
  }
}

/** One immediate operand shape of the binary format. */
type Operand =
  | ImmediateKind
  | "heap" // s33 heap type
  | "block" // block type
  | "u32"
  | "byte"
  | "sleb"
  | "f32"
  | "f64"
  | "memarg"
  | "br_table"
  | "select_types"
  | "try_table_catches";

const range = (from: number, to: number, operands: Operand[]) =>
  Array.from({ length: to - from + 1 }, (_, i) => [from + i, operands] as const);

/** Opcodes with immediates; every other single-byte opcode up to 0xd6 has none. */
const OPERANDS = new Map<number, Operand[]>([
  ...range(0x02, 0x04, ["block"]),
  [0x06, ["block"]], // try
  [0x07, ["tag"]], // catch
  [0x08, ["tag"]], // throw
  [0x09, ["u32"]], // rethrow
  [0x0c, ["u32"]],
  [0x0d, ["u32"]],
  [0x0e, ["br_table"]],
  [0x10, ["func"]],
  [0x11, ["type", "u32"]],
  [0x12, ["func"]],
  [0x13, ["type", "u32"]],
  [0x14, ["type"]],
  [0x15, ["type"]],
  [0x18, ["u32"]], // delegate
  [0x1c, ["select_types"]],
  [0x1f, ["block", "try_table_catches"]],
  ...range(0x20, 0x22, ["u32"]),
  [0x23, ["global"]],
  [0x24, ["global"]],
  [0x25, ["u32"]],
  [0x26, ["u32"]],
  ...range(0x28, 0x3e, ["memarg"]),
  [0x3f, ["u32"]],
  [0x40, ["u32"]],
  [0x41, ["sleb"]],
  [0x42, ["sleb"]],
  [0x43, ["f32"]],
  [0x44, ["f64"]],
  [0xd0, ["heap"]],
  [0xd2, ["func"]],
  [0xd5, ["u32"]],
  [0xd6, ["u32"]],
]);

/** block, loop, if, try and try_table: the instructions with a block type. */
export const opensBlock = (op: number) => OPERANDS.get(op)?.[0] === "block";
/** end, and the delegate that ends a try. */
export const closesBlock = (op: number) => op === 0x0b || op === 0x18;

/** 0xFB (GC) */
const GC_OPERANDS = new Map<number, Operand[]>([
  ...range(0, 30, []),
  [0, ["type"]],
  [1, ["type"]],
  ...range(2, 5, ["type", "u32"]),
  [6, ["type"]],
  [7, ["type"]],
  ...range(8, 10, ["type", "u32"]),
  ...range(11, 14, ["type"]),
  [16, ["type"]],
  [17, ["type", "type"]],
  [18, ["type", "u32"]],
  [19, ["type", "u32"]],
  ...range(20, 23, ["heap"]),
  [24, ["byte", "u32", "heap", "heap"]],
  [25, ["byte", "u32", "heap", "heap"]],
]);

/** 0xFC (misc) */
const MISC_OPERANDS = new Map<number, Operand[]>([
  ...range(0, 17, []),
  [8, ["u32", "u32"]],
  [9, ["u32"]],
  [10, ["u32", "u32"]],
  [11, ["u32"]],
  [12, ["u32", "u32"]],
  [13, ["u32"]],
  [14, ["u32", "u32"]],
  ...range(15, 17, ["u32"]),
]);

/** 0xFD (vector), including relaxed SIMD */
const SIMD_OPERANDS = new Map<number, Operand[]>([
  ...range(0, 0x113, []),
  ...range(0x00, 0x0b, ["memarg"]), // whole vectors, halves, splats
  ...range(0x0c, 0x0d, Array<Operand>(16).fill("byte")), // v128.const, i8x16.shuffle
  ...range(0x15, 0x22, ["byte"]), // extract_lane, replace_lane
  ...range(0x54, 0x5b, ["memarg", "byte"]), // load and store of one lane
  ...range(0x5c, 0x5d, ["memarg"]), // v128.load32_zero, v128.load64_zero
]);

/** 0xFE (threads). The fence has one reserved byte and the integer loads start at 16. */
const ATOMIC_OPERANDS = new Map<number, Operand[]>([
  ...range(0, 2, ["memarg"]),
  [3, ["byte"]],
  ...range(16, 78, ["memarg"]),
]);

const PREFIXED: ReadonlyMap<number, ReadonlyMap<number, Operand[]>> = new Map([
  [0xfb, GC_OPERANDS],
  [0xfc, MISC_OPERANDS],
  [0xfd, SIMD_OPERANDS],
  [0xfe, ATOMIC_OPERANDS],
]);

export const isDecodedPrefixedOpcode = (prefix: number, sub: number): boolean =>
  PREFIXED.get(prefix)?.has(sub) ?? false;

type InstructionVisitor = (offset: number, opcode: number, subopcode: number | undefined, fn: number) => void;

/** Reads instructions and value types of a section payload, and collects their index immediates if `collect` says so. */
export function instructionReader(payload: Uint8Array, visit: InstructionVisitor | undefined, collect: boolean) {
  const r = new Reader(payload);
  const out: CodeImmediate[] = [];
  const index = (kind: ImmediateKind) => {
    const offset = r.pos;
    const value = r.u32();
    if (collect) out.push({ kind, offset, width: r.pos - offset, value });
  };
  /** An s33 heap type or block type index: only a non-negative value is a type index. */
  const s33Type = () => {
    const offset = r.pos;
    const value = r.sleb();
    if (collect && value >= 0) out.push({ kind: "type", offset, width: r.pos - offset, value, signed: true });
  };
  const valType = () => {
    const b = r.byte();
    if (b === 0x63 || b === 0x64) s33Type();
  };
  const operand = (shape: Operand) => {
    switch (shape) {
      case "func":
      case "global":
      case "tag":
      case "type":
        index(shape);
        break;
      case "heap":
        s33Type();
        break;
      case "block": {
        const b = r.bytes[r.pos]!;
        if (b === 0x63 || b === 0x64) valType();
        else if (b >= 0x40 && b < 0x80)
          r.skip(1); // empty (0x40) or a one-byte value type
        else s33Type();
        break;
      }
      case "u32":
        r.u32();
        break;
      case "byte":
        r.skip(1);
        break;
      case "sleb":
        r.sleb();
        break;
      case "f32":
        r.skip(4);
        break;
      case "f64":
        r.skip(8);
        break;
      case "memarg":
        if (r.u32() & 64) r.u32();
        r.u32();
        break;
      case "br_table":
        for (let n = r.u32(); n >= 0; n--) r.u32(); // targets plus the default
        break;
      case "select_types":
        for (let n = r.u32(); n > 0; n--) valType();
        break;
      case "try_table_catches":
        for (let n = r.u32(); n > 0; n--) {
          const kind = r.byte();
          if (kind === 0x00 || kind === 0x01) index("tag");
          r.u32();
        }
        break;
    }
  };
  /** Answers the opcode. */
  const instruction = (fn: number): number => {
    const offset = r.pos;
    const op = r.byte();
    let operands: Operand[] | undefined;
    const prefixed = PREFIXED.get(op);
    if (prefixed) {
      const sub = r.u32();
      operands = prefixed.get(sub);
      if (!operands) throw new Error(`the opcode 0x${op.toString(16)} ${sub} is not decoded`);
      visit?.(offset, op, sub, fn);
    } else if (op > 0xd6) throw new Error(`opcode 0x${op.toString(16)} is not decoded`);
    else {
      visit?.(offset, op, undefined, fn);
      operands = OPERANDS.get(op);
    }
    for (const shape of operands ?? []) operand(shape);
    return op;
  };
  const skipLocals = () => {
    for (let groups = r.u32(); groups > 0; groups--) {
      r.u32();
      valType();
    }
  };
  return { r, out, index, valType, instruction, skipLocals };
}

/** A single function body without its size, positioned at the first instruction. */
export function functionReader(body: Uint8Array) {
  const reader = instructionReader(body, undefined, false);
  reader.skipLocals();
  return reader;
}

/** Visit the instructions of the initial values of a global section payload; `fn` is the global's place in it. */
export function visitGlobalValues(payload: Uint8Array, visit: InstructionVisitor): void {
  const { r, valType, instruction } = instructionReader(payload, visit, false);
  const count = r.u32();
  for (let global = 0; global < count; global++) {
    valType();
    r.skip(1); // whether it is mutable
    while (!closesBlock(instruction(global)));
  }
  if (r.pos !== payload.length) throw new Error("Invalid Wasm global section length");
}

/** Decode every index immediate of a code section payload, in order. */
export function codeImmediates(payload: Uint8Array, visit?: InstructionVisitor, collect = true): CodeImmediate[] {
  const { r, out, skipLocals, instruction } = instructionReader(payload, visit, collect);
  const count = r.u32();
  for (let f = 0; f < count; f++) {
    const size = r.u32();
    const end = r.pos + size;
    skipLocals();
    while (r.pos < end) instruction(f);
    if (r.pos !== end) throw new Error(`function ${f} body overran its size`);
  }
  return out;
}
