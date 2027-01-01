// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9157) What a command writes about a value it threw and nothing caught, before it ends with an error status. */
import { THROWN_SLOT } from "../../shared/contracts/thrown-value-abi.js";
import type { Instr, LocalDef } from "../../wasm/model/instructions.js";
import {
  i32Const,
  i32Local,
  ifEmpty,
  localGet,
  localSlotTable,
  localTee,
} from "../../runtime/wasmgc/values/emit-idioms.js";
import { HOST_AREA } from "./host-area.js";

/** For a value that is neither a text nor an object with a name or a message, or that the program cannot read. */
const UNREADABLE = "Uncaught exception";

/**
 * `(thrown) -> ()`: a line on `stream`, `name: message` or the thrown text. `open` makes ready what one slot of
 * `THROWN_SLOT` holds, and `writeText` writes it. `unreadable` writes the line for a value that fails to be read.
 */
export function thrownReportBody(
  writeBytes: number,
  reader: { readonly open: number; readonly writeText: number } | undefined,
  stream: number,
): { locals: LocalDef[]; body: Instr[]; unreadable: Instr[] } {
  const { at, locals } = localSlotTable(1, { length: i32Local("length") });
  const write = (text: string): Instr[] => [
    ...[...text].flatMap((unit, index): Instr[] => [
      i32Const(HOST_AREA.bytes + index),
      i32Const(unit.charCodeAt(0)),
      { op: "i32.store8", align: 0, offset: 0 },
    ]),
    i32Const(HOST_AREA.bytes + text.length),
    i32Const(stream),
    { op: "call", funcIdx: writeBytes },
    { op: "drop" },
  ];
  const unreadable = write(`${UNREADABLE}\n`);
  if (!reader) return { locals: [], body: unreadable, unreadable };
  const length = (slot: number): Instr[] => [localGet(0), i32Const(slot), { op: "call", funcIdx: reader.open }];
  const isOver = (least: number): Instr[] => [localTee(at.length), i32Const(least), { op: "i32.gt_s" }];
  /** Leaves whether the slot has a text of more than `least` units, which `at.length` then counts. */
  const has = (slot: number, least: number): Instr[] => [...length(slot), ...isOver(least)];
  const writeSlot: Instr[] = [localGet(at.length), i32Const(stream), { op: "call", funcIdx: reader.writeText }];
  const { name, constructorName, message, text } = THROWN_SLOT;
  /** An error without a `name` is called by its constructor's, as in `irThrownText`. */
  const nameLength: Instr = {
    op: "if",
    blockType: { kind: "val", type: { kind: "i32" } },
    then: [localGet(at.length)],
    else: length(constructorName),
  };
  return {
    locals,
    unreadable,
    body: [
      ...has(text, -1),
      ifEmpty<Instr>(writeSlot, [
        ...has(name, -1),
        nameLength,
        ...isOver(0),
        ifEmpty<Instr>(
          [...writeSlot, ...has(message, 0), ifEmpty<Instr>([...write(": "), ...writeSlot])],
          [...has(message, -1), ifEmpty<Instr>(writeSlot, write(UNREADABLE))],
        ),
      ]),
      ...write("\n"),
    ],
  };
}
