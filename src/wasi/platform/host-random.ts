// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a WASI host answers to `HOST_RANDOM` of `src/shared/contracts/host-random.ts`. */
import type { Instr } from "../../wasm/model/instructions.js";
import { i32Const, ifEmpty } from "../../runtime/wasmgc/values/emit-idioms.js";
import { HOST_AREA } from "./host-area.js";

/** The body of `HOST_RANDOM`. A host that has no entropy left ends the program instead of answering old bytes. */
export const hostRandomBody = (randomGet: number): Instr[] => [
  i32Const(HOST_AREA.word),
  i32Const(4),
  { op: "call", funcIdx: randomGet },
  ifEmpty<Instr>([{ op: "unreachable" }]),
  i32Const(HOST_AREA.word),
  { op: "i32.load", align: 2, offset: 0 },
  { op: "f64.convert_i32_u" },
  // The host can read the memory; bits that a program has do not stay there.
  i32Const(HOST_AREA.word),
  i32Const(0),
  { op: "i32.store", align: 2, offset: 0 },
];
