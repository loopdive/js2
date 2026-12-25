// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Memory that a program addresses itself, for languages with pointers. It is the module's own linear memory. No object
 * of the runtime lies in it, so an address and a reference never name the same place.
 */
import type { Instr } from "../../wasm/model/instructions.js";
import type { NumberKind } from "./machine-operators.js";

interface MemoryAccessForm {
  /** The kind of the value outside of memory. */
  readonly value: NumberKind;
  /** The exponent of the size in bytes. */
  readonly align: 0 | 1 | 2 | 3;
  readonly load: Extract<Instr, { op: `${string}.load${string}` }>["op"];
  readonly store: Extract<Instr, { op: `${string}.store${string}` }>["op"];
}

/** What lies at an address: a number of the given width, a narrow one with or without a sign. */
export const MEMORY_ACCESSES = {
  int8: { value: "i32", align: 0, load: "i32.load8_s", store: "i32.store8" },
  uint8: { value: "i32", align: 0, load: "i32.load8_u", store: "i32.store8" },
  int16: { value: "i32", align: 1, load: "i32.load16_s", store: "i32.store16" },
  uint16: { value: "i32", align: 1, load: "i32.load16_u", store: "i32.store16" },
  int32: { value: "i32", align: 2, load: "i32.load", store: "i32.store" },
  int64: { value: "i64", align: 3, load: "i64.load", store: "i64.store" },
  float32: { value: "f32", align: 2, load: "f32.load", store: "f32.store" },
  float64: { value: "f64", align: 3, load: "f64.load", store: "f64.store" },
} as const satisfies Readonly<Record<string, MemoryAccessForm>>;

export type MemoryAccess = keyof typeof MEMORY_ACCESSES;

/**
 * What the program promises about an access. `same`: what lies there was written with an access of the same width and
 * kind of number, and will be read with one, unless that other access is one of `any`. A language makes the promise for
 * its programs, as C does with its types.
 */
export type MemoryAlias = "same" | "any";

/**
 * Memory that is not the module's own. `group`: on a GPU, what the threads of a group share while they run. Its
 * addresses begin at zero too, so the instruction has to say which memory it means.
 */
export type MemorySpace = "group";
