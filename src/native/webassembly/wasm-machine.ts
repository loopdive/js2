// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A function that goes through LLVM and comes back as WebAssembly. It keeps the module's memory, globals and table: a
// number is an address as it stands, and an instruction of WebAssembly reads or writes a global. LLVM would put globals
// of its own into the memory, where they could lie on top of the program's data.

import type { ValueType } from "../decode-module.js";
import { SIMD } from "../../emit/opcodes.js";
import { LLVM_NUMBERS, LLVM_TYPES } from "../llvm-constants.js";
import { intrinsic, VECTOR } from "../llvm-library.js";
import type { Cell, Machine } from "../machine.js";
import type { Operation } from "../numeric-operations.js";

/** The names that cells have in the object file, by which `join.ts` finds the module's globals. */
export function cellSymbol(cell: Cell, type: ValueType): string {
  if (cell === "thrown tag") return "thrown";
  return "global" in cell ? `g${cell.global}` : `thrown_${cell.payload}_${type}`;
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

export const wasmMachine: Machine = {
  // The address 0 is an address like any other.
  attributes: "nounwind null_pointer_is_valid",
  hasReferences: false,
  numbers: NUMBERS,
  vectors: VECTORS,
  tailConvention: "fastcc",
  // LLVM allows the guaranteed form only between equal signatures. Its backend keeps the other one all the same.
  tailCall: (sameSignature) => (sameSignature ? "musttail" : "tail"),
  read: (cell, type) =>
    `call ${LLVM_TYPES[type]} asm sideeffect "global.get ${cellSymbol(cell, type)}\\0Alocal.set $0", "=r"() ${ACCESS}read)`,
  write: (cell, type, value) =>
    `call void asm sideeffect "local.get $0\\0Aglobal.set ${cellSymbol(cell, type)}", "r"(${LLVM_TYPES[type]} ${value}) ${ACCESS}write)`,
  pages: () => intrinsic("llvm.wasm.memory.size.i32", "i32", "i32 0"),
  grow: (_memory, pages) => intrinsic("llvm.wasm.memory.grow.i32", "i32", "i32 0", `i32 ${pages}`),
  address: (lines, _memory, offset, address) => {
    if (!address.startsWith("%")) {
      const at = BigInt.asUintN(32, BigInt(address)) + BigInt(offset);
      if (at >= 1n << 32n) lines.trapIf("true", "memory access out of bounds");
      return lines.define(`inttoptr i32 ${BigInt.asIntN(32, at)} to ptr`);
    }
    const at = lines.define(`inttoptr i32 ${address} to ptr`);
    return offset ? lines.define(`getelementptr inbounds i8, ptr ${at}, i32 ${offset}`) : at;
  },
  // The instruction itself tests the range.
  range: (lines, _memory, at) => lines.define(`inttoptr i32 ${at} to ptr`),
  // So does the call of an entry.
  callee: (lines, _table, index) => lines.define(`inttoptr i32 ${index} to ptr`),
};
