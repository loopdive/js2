// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10728) The functions of `system-calls.ts` that copy between a text's units and the bytes that a command shares. */
import type { TextCopy } from "../../../shared/contracts/system-calls.js";
import { JS_STRING } from "../../../shared/contracts/quickjs-layout.js";
import type { Instr } from "../../../wasm/model/instructions.js";
import {
  counterLoopInstrs,
  i32Const,
  i32Local,
  i64Const,
  localGet,
  localSet,
} from "../../wasmgc/values/emit-idioms.js";
import { COPY_LOCALS, type CopyBody, copyInWords } from "./copy-in-words.js";

const { data: UNITS, from: FROM, address: ADDRESS, count: COUNT, index: INDEX, word: WORD } = COPY_LOCALS;
const ANYWHERE = { align: 0, offset: 0 };
const BYTE: Instr[] = [localGet(ADDRESS), localGet(INDEX), { op: "i32.add" }];
const UNIT: Instr[] = [localGet(FROM), localGet(INDEX), { op: "i32.add" }];

/** With linear data a word holds four units, the first one in its low bits. */
const UNITS_OF_WORD = 4;
const LOW_BYTES = 0x00ff00ff00ff00ffn;
const LOW_PAIRS = 0x0000ffff0000ffffn;
/** `word = (word | word <shift> by) & mask` */
const moved = (shift: "i64.shl" | "i64.shr_u", by: bigint, mask: bigint): Instr[] => [
  ...[localGet(WORD), localGet(WORD), i64Const(by), { op: shift } as const, { op: "i64.or" } as const],
  ...[i64Const(mask), { op: "i64.and" } as const, localSet(WORD)],
];

/** The units are 16 bits wide each, behind the head of their string. */
function linearCopies(): Record<TextCopy, CopyBody> {
  const unit: Instr[] = [localGet(UNITS), ...UNIT, i32Const(1), { op: "i32.shl" }, { op: "i32.add" }];
  const place = { align: 0, offset: JS_STRING.size };
  const copied = (word: Instr[], single: Instr[]) => copyInWords(UNITS_OF_WORD, "i64", word, single);
  return {
    load_text: copied(
      [
        ...[...BYTE, { op: "i32.load", ...ANYWHERE } as const, { op: "i64.extend_i32_u" } as const, localSet(WORD)],
        ...moved("i64.shl", 16n, LOW_PAIRS),
        ...moved("i64.shl", 8n, LOW_BYTES),
        ...[...unit, localGet(WORD), { op: "i64.store", ...place } as const],
      ],
      [...unit, ...BYTE, { op: "i32.load8_u", ...ANYWHERE }, { op: "i32.store16", ...place }],
    ),
    store_text: copied(
      [
        ...[...unit, { op: "i64.load", ...place } as const],
        ...[i64Const(LOW_BYTES), { op: "i64.and" } as const, localSet(WORD)],
        ...moved("i64.shr_u", 8n, LOW_PAIRS),
        ...[...BYTE, localGet(WORD), localGet(WORD), i64Const(16n), { op: "i64.shr_u" } as const],
        ...[{ op: "i64.or" } as const, { op: "i32.wrap_i64" } as const, { op: "i32.store", ...ANYWHERE } as const],
      ],
      [...BYTE, ...unit, { op: "i32.load16_u", ...place }, { op: "i32.store8", ...ANYWHERE }],
    ),
  };
}

/** The body of each: `linear` units lie in the same memory, those of a GC array are read one by one. */
export function textCopies(units: "linear" | { readonly typeIdx: number }): Readonly<Record<TextCopy, CopyBody>> {
  if (units === "linear") return linearCopies();
  const { typeIdx } = units;
  const copied = (body: Instr[]): CopyBody => ({
    locals: [i32Local("index")],
    body: counterLoopInstrs({ i: INDEX, bound: [localGet(COUNT)], body }),
  });
  return {
    load_text: copied([
      ...[localGet(UNITS), ...UNIT, ...BYTE],
      ...[{ op: "i32.load8_u", ...ANYWHERE } as const, { op: "array.set", typeIdx } as const],
    ]),
    store_text: copied([
      ...[...BYTE, localGet(UNITS), ...UNIT],
      ...[{ op: "array.get_u", typeIdx } as const, { op: "i32.store8", ...ANYWHERE } as const],
    ]),
  };
}
