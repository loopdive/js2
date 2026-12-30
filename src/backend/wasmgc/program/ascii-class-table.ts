// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { matchBitmap } from "../../../runtime/wasmgc/values/advance-ascii-prefix-body.js";
import { i32Const as n, localGet as get, localSet as set } from "../../../runtime/wasmgc/values/emit-idioms.js";
import {
  ASCII_TOKEN_REGION_BITMAP,
  ASCII_TOKEN_REGION_CONSUME,
  ASCII_TOKEN_REGION_EXIT,
  ASCII_TOKEN_REGION_PUNCTUATION_BITMAP,
  ASCII_TOKEN_REGION_SKIP,
  ASCII_TOKEN_REGION_WORD,
  ASCII_TOKEN_REGION_WORD_SHIFT,
} from "../../../shared/contracts/ascii-token-region.js";
import { NATIVE_STR_FIELD_DATA, NATIVE_STR_FIELD_OFF } from "../../../runtime/wasmgc/values/string-layouts.js";
import { ASCII_WORD_ENTRY_BITMAP } from "../../../shared/contracts/ascii-word-entry.js";
import { hasDataPrototype } from "../../../shared/contracts/settled-verdict.js";
import { rewriteChildren, walkInstructionMultiplicity } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";

const ASCII_LIMIT = 128;
const exit = 1;
const consume = 2;
const reject = 8;
const punctuation = 4;
const groups = {
  dispatch: [
    [ASCII_TOKEN_REGION_EXIT, exit],
    [ASCII_TOKEN_REGION_CONSUME, consume],
    [ASCII_TOKEN_REGION_PUNCTUATION_BITMAP, punctuation],
    [ASCII_TOKEN_REGION_BITMAP, ASCII_TOKEN_REGION_WORD],
  ],
  word: [
    [ASCII_WORD_ENTRY_BITMAP, consume],
    [ASCII_WORD_ENTRY_BITMAP + 4, exit],
  ],
} as const;
type Mode = keyof typeof groups;
type WordBatch = { cursor: number; length: number; read: NeutralInstr[] };
type Edit = {
  ops: NeutralInstr[];
  start: number;
  count: number;
  bit?: number;
  batch?: WordBatch;
  stop?: boolean;
  validateExit?: boolean;
};

// The templates are finite Wasm instruction trees, including nested bitmap
// branches. Match every immediate and reject extra fields or accessors.
function matchesTemplate(actual: unknown, pattern: unknown): boolean {
  if (pattern === null || typeof pattern !== "object")
    return typeof pattern !== "function" && Object.is(actual, pattern);
  if (actual === null || typeof actual !== "object" || Array.isArray(actual) !== Array.isArray(pattern)) return false;
  if (!hasDataPrototype(actual) || !hasDataPrototype(pattern)) return false;
  const keys = Reflect.ownKeys(pattern);
  if (Reflect.ownKeys(actual).length !== keys.length) return false;
  for (const key of keys) {
    const field = Object.getOwnPropertyDescriptor(actual, key);
    const wanted = Object.getOwnPropertyDescriptor(pattern, key);
    if (!field || !wanted || !("value" in field) || !("value" in wanted) || !matchesTemplate(field.value, wanted.value))
      return false;
  }
  return true;
}

function startsWith(ops: NeutralInstr[], start: number, expected: NeutralInstr[]): boolean {
  return start >= 0 && expected.every((pattern, i) => matchesTemplate(ops[start + i], pattern));
}

function asciiRange(character: number, depth: number): NeutralInstr[] {
  return [{ op: "local.tee", index: character }, n(ASCII_LIMIT), { op: "i32.ge_u" }, { op: "br_if", depth }];
}

function editScan(loop: NeutralInstr, character: number, depth: number, tests: NeutralInstr[]): Edit | undefined {
  if (loop.op !== "loop") return;
  const ops = loop.body;
  const ascii = asciiRange(character, depth);
  const start = ops.findIndex((op) => op.op === "local.tee" && op.index === character);
  if (ops[start - 1]?.op !== "sequence.get_unsigned" || !startsWith(ops, start, [...ascii, ...tests])) return;
  // The new exit check relies on the table load dominating the loop exit.
  // Only an out-of-input branch may leave before that load, and it must
  // reach the outer failure, never an exit carrying an old class.
  const [cursorRead, length, , , data, offset, , , load] = ops;
  if (
    start !== 9 ||
    load?.op !== "sequence.get_unsigned" ||
    cursorRead?.op !== "local.get" ||
    length?.op !== "local.get" ||
    data?.op !== "local.get" ||
    offset?.op !== "local.get" ||
    !startsWith(ops, 0, [
      get(cursorRead.index),
      get(length.index),
      { op: "i32.ge_u" },
      { op: "br_if", depth },
      get(data.index),
      get(offset.index),
      get(cursorRead.index),
      { op: "i32.add" },
      {
        op: "sequence.get_unsigned",
        type: load.type,
        ...(load.inBounds ? { inBounds: true } : {}),
      },
    ])
  )
    return;
  // Exactly one cursor increment and one backedge follow all of the tests.
  const tail = ops.slice(start + ascii.length + tests.length);
  const [cursor, step, increment, save, repeat] = tail;
  if (
    tail.length !== 5 ||
    cursor?.op !== "local.get" ||
    cursor.index !== cursorRead.index ||
    step?.op !== "i32.const" ||
    step.value !== 1 ||
    increment?.op !== "i32.add" ||
    save?.op !== "local.set" ||
    save.index !== cursor.index ||
    repeat?.op !== "br" ||
    repeat.depth !== 0
  )
    return;
  return { ops, start, count: ascii.length + tests.length };
}

function dispatchEdits(ops: NeutralInstr[], character: number): Edit[] | undefined {
  const branch = ops.findIndex((op) => op.op === "local.get" && op.index === ASCII_TOKEN_REGION_SKIP);
  const skip = ops[branch + 1],
    punctuate = ops[branch + 2];
  if (branch < 0 || skip?.op !== "if" || !skip.else || punctuate?.op !== "block") return;
  const guarded = skip.then[0];
  if (guarded?.op !== "block") return;
  const scan = guarded.body.at(-2);
  if (
    scan?.op !== "block" ||
    scan.body.length !== 1 ||
    skip.then.length !== 2 ||
    !startsWith(skip.then, 1, [{ op: "br", depth: 1 }]) ||
    !startsWith(guarded.body, guarded.body.length - 1, [{ op: "br", depth: 1 }])
  )
    return;
  const stop = matchBitmap(character, ASCII_TOKEN_REGION_EXIT);
  const take = matchBitmap(character, ASCII_TOKEN_REGION_CONSUME);
  const loop = editScan(scan.body[0]!, character, 2, [
    ...stop,
    { op: "br_if", depth: 1 },
    ...take,
    { op: "i32.eqz" },
    { op: "br_if", depth: 2 },
  ]);
  const plain = skip.else.length - 4;
  const punct = matchBitmap(character, ASCII_TOKEN_REGION_PUNCTUATION_BITMAP);
  const word = matchBitmap(character, ASCII_TOKEN_REGION_BITMAP);
  const end = ops.length - word.length - 4;
  if (
    !loop ||
    skip.else[plain - 1]?.op !== "sequence.get_unsigned" ||
    !startsWith(skip.else, plain, asciiRange(character, 1)) ||
    !startsWith(punctuate.body, 0, [...punct, { op: "i32.eqz" }, { op: "br_if", depth: 0 }]) ||
    !startsWith(ops, end - 1, [
      get(character),
      ...word,
      n(ASCII_TOKEN_REGION_WORD_SHIFT),
      { op: "i32.shl" },
      { op: "i32.or" },
      { op: "return" },
    ])
  )
    return;
  return [
    // A nonzero class leaves the loop. Validate the reason once on that
    // edge, still inside the guard and before publishing the skipped cursor.
    { ...loop, stop: true },
    { ops: guarded.body, start: guarded.body.length - 1, count: 0, validateExit: true },
    { ops: skip.else, start: skip.else.length, count: 0 },
    { ops: punctuate.body, start: 0, count: punct.length, bit: punctuation },
    { ops, start: end, count: word.length + 2, bit: ASCII_TOKEN_REGION_WORD },
  ];
}

/** Match the pure native UTF-16 read and its guarded cursor and length. */
function wordBatch(ops: NeutralInstr[], at: number, loop: Edit): WordBatch | undefined {
  const [cursor, length, , , data, offset] = loop.ops;
  const flat = ops[at - 6],
    loadData = ops[at - 5];
  if (
    cursor?.op !== "local.get" ||
    length?.op !== "local.get" ||
    data?.op !== "local.get" ||
    offset?.op !== "local.get" ||
    flat?.op !== "local.get" ||
    loadData?.op !== "record.get" ||
    loadData.field !== NATIVE_STR_FIELD_DATA ||
    !startsWith(ops, at - 4, [
      set(data.index),
      get(flat.index),
      { op: "record.get", type: loadData.type, field: NATIVE_STR_FIELD_OFF },
      set(offset.index),
    ])
  )
    return;
  return { cursor: cursor.index, length: length.index, read: loop.ops.slice(4, 9) };
}

function scanWordPairs({ cursor, length, read }: WordBatch, limit: number, classify: NeutralInstr[]): NeutralInstr {
  const advance = (): NeutralInstr[] => [
    ...read.map((op) => ({ ...op })),
    ...classify.map((op) => ({ ...op })),
    { op: "br_if", depth: 2 },
    get(cursor),
    n(1),
    { op: "i32.add" },
    set(cursor),
  ];
  return {
    op: "block",
    blockType: { kind: "empty" },
    body: [
      // Neither the length nor the input changes inside the pure loop.
      // Compare signed so even an empty string has a valid limit (-1).
      get(length),
      n(1),
      { op: "i32.sub" },
      set(limit),
      {
        op: "loop",
        blockType: { kind: "empty" },
        body: [
          get(cursor),
          get(limit),
          { op: "i32.ge_s" },
          { op: "br_if", depth: 1 },
          ...advance(),
          ...advance(),
          { op: "br", depth: 0 },
        ],
      },
    ],
  };
}

function wordEdits(ops: NeutralInstr[], character: number): Edit[] | undefined {
  const at = ops.findIndex((op) => op.op === "block" && op.body.length === 1 && op.body[0]?.op === "loop");
  const scan = ops[at],
    finish = ops[at + 9];
  if (at < 0 || scan?.op !== "block" || finish?.op !== "if") return;
  const accepted = matchBitmap(character, ASCII_WORD_ENTRY_BITMAP);
  const exits = matchBitmap(character, ASCII_WORD_ENTRY_BITMAP + 4);
  const loop = editScan(scan.body[0]!, character, 1, [...accepted, { op: "i32.eqz" }, { op: "br_if", depth: 1 }]);
  // A non-ASCII load is necessarily before EOF. Jump straight to the
  // same miss as both the empty word and the non-ASCII terminal, only
  // when the skipped instructions are exactly these inert checks.
  const cursor = loop?.ops[0],
    length = loop?.ops[1],
    start = ops[at + 2];
  if (
    !loop ||
    scan.body.length !== 1 ||
    scan.blockType.kind !== "empty" ||
    cursor?.op !== "local.get" ||
    length?.op !== "local.get" ||
    start?.op !== "local.get" ||
    new Set([cursor.index, length.index, character]).size !== 3 ||
    !startsWith(ops, at + 1, [
      get(cursor.index),
      get(start.index),
      { op: "i32.sub" },
      { op: "i32.eqz" },
      { op: "br_if", depth: 0 },
      get(cursor.index),
      get(length.index),
      { op: "i32.lt_u" },
    ]) ||
    !startsWith(finish.then, 0, [
      get(character),
      n(ASCII_LIMIT),
      { op: "i32.ge_u" },
      { op: "br_if", depth: 1 },
      ...exits,
      { op: "i32.eqz" },
      { op: "br_if", depth: 1 },
    ])
  )
    return;
  const batch = wordBatch(ops, at, loop);
  return [
    { ...loop, stop: true },
    { ops: finish.then, start: 0, count: 4 + exits.length, bit: exit },
    ...(batch ? [{ ops: scan.body, start: 0, count: 0, batch }] : []),
  ];
}

/** Specialize only the private native scanner whose full bitmap tuple agrees on
 * every input edge. Preserve the native guard before each table load. */
export function asciiClassTables(mod: PhysicalModuleStorage<NeutralInstr>) {
  const tables = new Map<string, number>();
  let tableType: number | undefined;
  function table(bytes: number[]): { type: number; global: number } {
    if (tableType === undefined) {
      tableType = indexPhysicalTypes(mod.types).entries.length;
      mod.types.push({ kind: "array", name: "$AsciiCharacterClasses", element: { kind: "i8" }, mutable: false });
    }
    const key = String.fromCharCode(...bytes);
    let global = tables.get(key);
    if (global === undefined) {
      global = mod.globals.length;
      mod.globals.push({
        name: "asciiCharacterClasses" + tables.size,
        type: { kind: "ref", typeIdx: tableType },
        mutable: false,
        init: [...bytes.map(n), { op: "sequence.new_fixed", type: tableType, length: bytes.length }],
      });
      tables.set(key, global);
    }
    return { type: tableType, global };
  }
  return (
    fn: WasmFunction<NeutralInstr>,
    arity: number,
    mode: Mode,
    constants: ReadonlyMap<number, NeutralInstr>,
  ): WasmFunction<NeutralInstr> => {
    const words = groups[mode].map(([first, bit]) => ({
      bit,
      values: Array.from({ length: 4 }, (_, i) => constants.get(first + i)),
    }));
    if (words.some(({ values }) => values.some((word) => word?.op !== "i32.const"))) return fn;
    const frame = fn.locals.findIndex(({ name, type }) => name === "character" && type.kind === "i32");
    const guard = fn.body[0];
    if (frame < 0 || guard?.op !== "block" || guard.blockType.kind !== "empty") return fn;
    const character = arity + frame;
    const edits = mode === "dispatch" ? dispatchEdits(guard.body, character) : wordEdits(guard.body, character);
    if (!edits) return fn;
    // A changed branch can only be used under its matched parent. A
    // repeated ancestor exposes every edit below it to another edge.
    let writes = 0;
    const visits = walkInstructionMultiplicity([fn.body], (op) => {
      if ((op.op === "local.set" || op.op === "local.tee") && op.index === character) writes++;
    });
    if (edits.some((edit) => visits.get(edit.ops) !== 1)) return fn;
    if (writes !== (mode === "dispatch" ? 2 : 1)) return fn;
    const bytes = Array.from({ length: ASCII_LIMIT }, (_, c) =>
      words.reduce((bits, { bit, values }) => {
        const word = values[c >>> 5];
        return word?.op === "i32.const" && (word.value >>> (c & 31)) & 1 ? bits | bit : bits;
      }, 0),
    );
    // Encode the loop action itself. Zero means consume, one bit identifies
    // a proved exit, and a distinct nonzero value means fall back. The two
    // scanners resolve overlapping consume and exit sets in opposite orders.
    // On the no-skip route, a consuming unit could itself be punctuation
    // or a word. Keep the original scanner for these ambiguous tuples.
    if (mode === "dispatch" && bytes.some((bits) => !(bits & exit) && bits & consume && bits !== consume)) return fn;
    const classes = table(
      bytes.map((bits) => {
        if (mode === "word") return bits & consume ? 0 : bits & exit ? exit : reject;
        return bits & exit ? bits : bits & consume ? 0 : bits | reject;
      }),
    );
    const scratch = arity + fn.locals.length;
    const classTable: NeutralInstr = {
      op: "global.get",
      index: classes.global,
    };
    // Both action and the no-skip edge check this character against the immutable table length.
    const loadClass: NeutralInstr = {
      op: "sequence.get_unsigned",
      type: classes.type,
      inBounds: true,
    };
    // Keep the UTF-16 rejection edge independent of the table load.
    // The pair loop is nested one block deeper than the scalar tail.
    const action = (depth: number): NeutralInstr[] => [
      ...asciiRange(character, depth),
      classTable,
      get(character),
      loadClass,
      { op: "local.tee", index: scratch },
    ];
    const locals = [...fn.locals, { name: "asciiClass", type: { kind: "i32" } as const }];
    const patches = new Map<NeutralInstr[], Map<number, Edit>>();
    for (const edit of edits) {
      const byIndex = patches.get(edit.ops) ?? new Map<number, Edit>();
      byIndex.set(edit.start, edit);
      patches.set(edit.ops, byIndex);
    }
    const seen = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    const rewrite = (ops: NeutralInstr[]): NeutralInstr[] => {
      const known = seen.get(ops);
      if (known) return known;
      const out: NeutralInstr[] = [];
      seen.set(ops, out);
      const changes = patches.get(ops);
      let i = 0;
      while (i < ops.length) {
        const edit = changes?.get(i);
        if (edit?.stop) {
          out.push(...action(2), { op: "br_if", depth: 1 });
          i += edit.count;
          continue;
        }
        if (edit?.bit !== undefined) {
          out.push(get(scratch), n(edit.bit), { op: "i32.and" });
          i += edit.count;
          continue;
        }
        if (edit?.batch) {
          const limit = arity + locals.length;
          locals.push({ name: "pairLimit", type: { kind: "i32" } });
          out.push(scanWordPairs(edit.batch, limit, action(3)));
        } else if (edit?.validateExit)
          out.push(get(scratch), n(exit), { op: "i32.and" }, { op: "i32.eqz" }, { op: "br_if", depth: 0 });
        out.push(rewriteChildren(ops[i++]!, rewrite));
      }

      if (changes?.has(ops.length)) out.push(classTable, get(character), loadClass, set(scratch));
      return out;
    };
    return { ...fn, body: rewrite(fn.body), locals };
  };
}
