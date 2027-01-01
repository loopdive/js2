// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10728) What the copies of `system-calls.ts` and `text-copies.ts` share: `(data, from, address, count) -> ()`. */
import type { Instr, LocalDef } from "../../wasm/model/instructions.js";
import { counterLoopInstrs, i32Const, i32Local, localGet } from "../../runtime/wasmgc/values/emit-idioms.js";

export type CopyBody = { locals: LocalDef[]; body: Instr[] };
export const COPY_LOCALS = { data: 0, from: 1, address: 2, count: 3, index: 4, word: 5 } as const;

/** Runs `word` for each `width` elements from the local `index` on, and `single` for each one that is left. */
export const copyInWords = (width: number, kind: "i64" | "v128", word: Instr[], single: Instr[]): CopyBody => ({
  locals: [i32Local("index"), { name: "word", type: { kind } }],
  body: [
    ...counterLoopInstrs({
      i: COPY_LOCALS.index,
      bound: [localGet(COPY_LOCALS.count), i32Const(width - 1), { op: "i32.sub" }],
      body: word,
      step: width,
    }),
    ...counterLoopInstrs({ i: COPY_LOCALS.index, bound: [localGet(COPY_LOCALS.count)], body: single }),
  ],
});
