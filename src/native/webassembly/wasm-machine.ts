// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A function that goes through LLVM and comes back as WebAssembly. It keeps the module's memory, globals and table: a
// number is an address as it stands, and an instruction of WebAssembly reads or writes a global. LLVM would put globals
// of its own into the memory, where they could lie on top of the program's data.

import { NativeUnsupportedError, type NumericType, type ValueType } from "../decode-module.js";
import { OP, SIMD } from "../../emit/opcodes.js";
import { LLVM_NUMBERS, LLVM_TYPES } from "../llvm-constants.js";
import { intrinsic, VECTOR } from "../llvm-library.js";
import type { Cell, Machine } from "../machine.js";
import type { Operation } from "../numeric-operations.js";
import type { TailCalls } from "./tail-calls.js";

/** The names that cells have in the object file, by which `join-object.ts` finds the module's globals. */
export function cellSymbol(cell: Cell, type: ValueType): string {
  if (cell === "thrown tag") return "thrown";
  if ("global" in cell) return cell.global.slice(1);
  return "handed" in cell ? `handed_${cell.handed}_${type}` : `thrown_${cell.payload}_${type}`;
}

/** A cell as a global of the joined module. */
export interface NamedCell {
  readonly symbol: string;
  readonly type: NumericType;
}

export const namedCell = (cell: Cell, type: ValueType): NamedCell => ({
  symbol: cellSymbol(cell, type),
  type: numeric(type),
});

/** `type`, if it is one of a number: LLVM has no value for a reference. */
export function numeric(type: ValueType): NumericType {
  if (type === "funcref" || type === "externref" || type === "exnref")
    throw new NativeUnsupportedError(`a value of the type ${type}`);
  return type;
}

/** Conversions and choices that WebAssembly defines for every number, so that LLVM needs no tests around them. */
const NUMBERS: ReadonlyMap<number, Operation> = new Map(
  (["f32", "f64"] as const).flatMap((float, f) => {
    const llvm = LLVM_NUMBERS[float];
    const least = f === 0 ? 0x96 : 0xa4;
    return [
      ...["minimum", "maximum"].map((name, i): [number, Operation] => [
        least + i,
        {
          operands: [float, float],
          result: float,
          text: (a, b) => intrinsic(`llvm.${name}.${float}`, llvm, `${llvm} ${a}`, `${llvm} ${b}`),
        },
      ]),
      ...(["i32", "i64"] as const).flatMap((to, t) =>
        ["signed", "unsigned"].flatMap((sign, s): [number, Operation][] => {
          const conversion = (name: string): Operation => ({
            operands: [float],
            result: to,
            text: (a) => intrinsic(`${name}.${to}.${float}`, to, `${llvm} ${a}`),
          });
          return [
            [0xa8 + 6 * t + 2 * f + s, conversion(`llvm.wasm.trunc.${sign}`)],
            [0xfc00 + 4 * t + 2 * f + s, conversion(`llvm.fpto${sign[0]}i.sat`)],
          ];
        }),
      ),
    ];
  }),
);

/** LLVM would write the bytes to its own stack in the memory for the general form. */
const VECTORS: ReadonlyMap<number, Operation> = new Map([
  [
    SIMD.i8x16_swizzle,
    {
      operands: ["v128", "v128"],
      result: "v128",
      text: (a, b) => intrinsic("llvm.wasm.swizzle", VECTOR, `${VECTOR} ${a}`, `${VECTOR} ${b}`),
    },
  ],
]);

/**
 * The attributes tell LLVM's optimizer that a write to the memory changes no global, and the other way round. Its backend
 * does not read them and would move a read behind a write, but for `sideeffect`. LLVM has a kind of variable for globals,
 * whose backend fails where the optimizer made one store of two (LLVM 18).
 */
const ACCESS = "nounwind willreturn memory(inaccessiblemem: ";

/** A function of WebAssembly has no address for LLVM, and a segment that the module uses up at its start has no size. */
const REFUSED: ReadonlyMap<number, string> = new Map([
  ...[
    OP.throw_ref,
    OP.call_ref,
    OP.return_call_ref,
    OP.table_get,
    OP.table_set,
    OP.ref_null,
    OP.ref_is_null,
    OP.ref_func,
    OP.ref_as_non_null,
  ].map((op): [number, string] => [op, "a function or an exception as a value"]),
  ...[0xfc08, 0xfc09].map((op): [number, string] => [op, "an instruction for a data segment"]),
]);

export const CELL_ACCESS: Pick<Machine, "read" | "write"> = {
  read: (cell, type) =>
    `call ${LLVM_TYPES[type]} asm sideeffect "global.get ${cellSymbol(cell, type)}\\0Alocal.set $0", "=r"() ${ACCESS}read)`,
  write: (cell, type, value) =>
    `call void asm sideeffect "local.get $0\\0Aglobal.set ${cellSymbol(cell, type)}", "r"(${LLVM_TYPES[type]} ${value}) ${ACCESS}write)`,
};

/** Behind the parameters of every function. The address 0 is an address like any other. */
export const ATTRIBUTES = "nounwind null_pointer_is_valid";

export const wasmMachine = (tailCalls: TailCalls): Machine => ({
  ...CELL_ACCESS,
  refused: REFUSED,
  numbers: NUMBERS,
  vectors: VECTORS,
  tailConvention: "fastcc",
  handed: () => new Set(),
  tailCall: (lines, call) => tailCalls.instruction(lines, call),
  pages: () => intrinsic("llvm.wasm.memory.size.i32", "i32", "i32 0"),
  grow: (_memory, pages) => intrinsic("llvm.wasm.memory.grow.i32", "i32", "i32 0", `i32 ${pages}`),
  address: (lines, _memory, offset, address) => {
    if (!address.startsWith("%")) {
      const at = BigInt.asUintN(32, BigInt(address)) + BigInt(offset);
      if (at >= 1n << 32n) lines.trapIf("true", "memory access out of bounds");
      return lines.define(`inttoptr i32 ${BigInt.asIntN(32, at)} to ptr`);
    }
    // For LLVM an offset has a sign, so one from 2 GB would be a step back.
    if (offset >= 2 ** 31) {
      lines.trapIf(lines.define(`icmp ugt i32 ${address}, ${2 ** 32 - 1 - offset}`), "memory access out of bounds");
      return lines.define(`inttoptr i32 ${lines.define(`add nuw i32 ${address}, ${offset - 2 ** 32}`)} to ptr`);
    }
    const at = lines.define(`inttoptr i32 ${address} to ptr`);
    return offset ? lines.define(`getelementptr inbounds i8, ptr ${at}, i32 ${offset}`) : at;
  },
  // The instruction itself tests the range.
  byteCountType: "i32",
  range: (lines, _memory, at) => lines.define(`inttoptr i32 ${at} to ptr`),
  // So does the call of an entry.
  callee: (lines, _table, index) => lines.define(`inttoptr i32 ${index} to ptr`),
});
