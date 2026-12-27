// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Emit-idiom builders for the native runtime (#3105; moved from
// `src/codegen/` with its only user, the JSON bodies, in #7350 B2c-2).
//
// The runtime hand-rolls the same small Wasm instruction scaffolds at
// dozens of sites — one copy per operation. Each copy re-derives the same
// operand order, branch depths, and local layout by hand, which is both
// duplication and a latent bug surface (a mistyped operand or a wrong branch
// depth is exactly what the stack-balance layers exist to catch).
//
// These builders return the **byte-identical** instruction sequence the sites
// already emit — same ops, same operand order, same `blockType`, same branch
// depths — so migrating a site is provably a no-op for the emitted binary
// (`scripts/prove-emit-identity.mjs`).
//
// (#8379) They only arrange instructions, so they serve a neutral body and a
// body of GC instructions alike: `I` is the instruction type of the caller.

import type { BlockType, LocalDef } from "../../../wasm/model/instructions.js";
import {
  COMPARABLE_OBJECT,
  type Conditional,
  type LoweredInstr,
  type NeutralInstr,
  type PlainInstr,
} from "../../../wasm/model/neutral-instructions.js";

/** `block { loop { … } }` over the instruction type of the caller. */
type BlockLoop<I> = {
  op: "block";
  blockType: BlockType;
  body: { op: "loop"; blockType: BlockType; body: I[] }[];
};

/**
 * Counted forward loop: `for (; i < bound; i += step) { body }`.
 *
 * This is the counter-loop idiom of #3105 — a `block { loop { … } }` nest whose
 * head tests `i >= bound` (signed) and `br_if`s out of the enclosing block, runs
 * `body`, then increments `i` by `step` and `br`s back to the loop top. It is the
 * exact scaffold hand-rolled across the WasmGC runtimes (e.g. the JSON string /
 * value writers in `json-bodies.ts`).
 *
 * The caller supplies:
 *  - `i`      — the local holding the counter (read for the guard + the bump);
 *  - `bound`  — the instructions that push the (signed-`i32`) loop bound; the
 *               guard compares `i >= bound` via `i32.ge_s`;
 *  - `body`   — the loop body. Its branch depths are relative to the `loop`
 *               exactly as when hand-rolled: `br 0` continues, `br 1` exits — the
 *               builder wraps `body` in the identical two-level nest, so any
 *               `br`/`br_if` already inside `body` keeps its meaning unchanged;
 *  - `step`   — the increment (default `1`).
 *
 * Returns a single `block` instruction (the whole scaffold), so a call site
 * spreads it: `...counterLoopInstrs({ i, bound, body })`.
 */
export function counterLoopInstrs<I extends LoweredInstr>(opts: {
  i: number;
  bound: I[];
  body: I[];
  step?: number;
}): BlockLoop<I | PlainInstr>[] {
  const { i, bound, body, step = 1 } = opts;
  return whileLoopInstrs<I | PlainInstr>([
    localGet(i),
    ...bound,
    { op: "i32.ge_s" },
    { op: "br_if", depth: 1 },
    ...body,
    localGet(i),
    i32Const(step),
    { op: "i32.add" },
    localSet(i),
  ]);
}

/**
 * `block { loop { body; br 0 } }`: inside `body`, `br_if 1` / `br 1` exit and
 * `br 0` continues. The trailing `br 0` repeats the loop.
 */
export function whileLoopInstrs<I extends LoweredInstr>(body: I[]): BlockLoop<I | PlainInstr>[] {
  return [blockLoop<I | PlainInstr>([...body, { op: "br", depth: 0 }])];
}

/** (#7700) The one-instruction operands the RegExp bodies (`regexp-test-body.ts` and its tails) are written with. */
/** `while (local) body`, where `body` counts it down. */
export const whileAbove0 = (local: number, body: NeutralInstr[]): NeutralInstr[] =>
  whileLoopInstrs<NeutralInstr>([localGet(local), { op: "i32.eqz" }, { op: "br_if", depth: 1 }, ...body]);

export const localGet = (index: number): PlainInstr => ({ op: "local.get", index });
export const localSet = (index: number): PlainInstr => ({ op: "local.set", index });
export const localTee = (index: number): PlainInstr => ({ op: "local.tee", index });
export const i32Const = (value: number): PlainInstr => ({ op: "i32.const", value });
export const i64Const = (value: bigint): PlainInstr => ({ op: "i64.const", value });
export const f64Const = (value: number): PlainInstr => ({ op: "f64.const", value });
export const globalGet = (index: number): PlainInstr => ({ op: "global.get", index });
export const globalSet = (index: number): PlainInstr => ({ op: "global.set", index });
export const recordGet = (type: number, field: number): NeutralInstr => ({ op: "record.get", type, field });
export const recordSet = (type: number, field: number): NeutralInstr => ({ op: "record.set", type, field });
export const objectIs = (type: number): NeutralInstr => ({ op: "object.is", type });
export const objectAs = (type: number): NeutralInstr => ({ op: "object.as", type });
export const objectNull = (type: number): NeutralInstr => ({ op: "object.null", type });
export const nullableRef = (typeIdx: number) => ({ kind: "ref_null" as const, typeIdx });

/**
 * The i32 in local `position` clamped to `[0, length]`, pushed: `max(0, min(position, length))`. Leaves `position`
 * holding `max(0, position)`.
 */
export function clampToLength(position: number, length: number): PlainInstr[] {
  return [
    localGet(position),
    i32Const(0),
    localGet(position),
    i32Const(0),
    { op: "i32.gt_s" },
    { op: "select" },
    localTee(position),
    localGet(length),
    localGet(position),
    localGet(length),
    { op: "i32.lt_s" },
    { op: "select" },
  ];
}

/** `lo <= value <= hi` (unsigned), as an i32; `value` is emitted twice, so it must be a pure read. */
export function inRangeInstrs(value: readonly NeutralInstr[], lo: number, hi: number): NeutralInstr[] {
  return [...value, i32Const(lo), { op: "i32.ge_u" }, ...value, i32Const(hi), { op: "i32.le_u" }, { op: "i32.and" }];
}

/** (#7700) `if (cond) { then } else { otherwise }` over the i32 on the stack, leaving nothing. */
export function ifEmpty<I extends LoweredInstr>(then: I[], otherwise: I[] = []): Conditional<I> {
  return { op: "if", blockType: { kind: "empty" }, then, else: otherwise };
}

/** (#8332) `if (cond) { then } else { otherwise }` over the i32 on the stack, each arm leaving an i32. */
export function i32If(then: NeutralInstr[], otherwise: NeutralInstr[]): NeutralInstr {
  return { op: "if", blockType: { kind: "val", type: { kind: "i32" } }, then, else: otherwise };
}

/** (#8332) An i32 local's definition. */
export const i32Local = (name: string): LocalDef => ({ name, type: { kind: "i32" } });
const chosenBy =
  (compare: "i32.lt_s" | "i32.gt_s") =>
  (a: NeutralInstr[], b: NeutralInstr[]): NeutralInstr[] => [...a, ...b, ...a, ...b, { op: compare }, { op: "select" }];
/** min(a, b) of two i32 values pushed by `a` and `b`, which run twice. */
export const minimum = chosenBy("i32.lt_s");
/** max(a, b), likewise. */
export const maximum = chosenBy("i32.gt_s");
/** `local += by`. */
export const increment = (local: number, by = 1): PlainInstr[] => [
  localGet(local),
  i32Const(by),
  { op: "i32.add" },
  localSet(local),
];
/** `local === value`, an i32 truth value. */
export const equals = (local: number, value: number): PlainInstr[] => [
  localGet(local),
  i32Const(value),
  { op: "i32.eq" },
];
/** The bits of the i32 local from `shift` up that `mask` keeps. */
export const shifted = (local: number, shift: number, mask: number): PlainInstr[] => [
  localGet(local),
  i32Const(shift),
  { op: "i32.shr_u" },
  i32Const(mask),
  { op: "i32.and" },
];

/** (#7844) The object or null in the dynamic `value` as a reference `object.same` compares. */
export const asEq = (...value: readonly NeutralInstr[]): NeutralInstr[] => [
  ...value,
  { op: "value.to_object" },
  { op: "object.as", type: COMPARABLE_OBJECT, nullable: true },
];
/** Whether the object or null in the dynamic `value` is the dynamic `held`: SameValue of objects is identity. */
export const isHeldObject = (value: readonly NeutralInstr[], held: readonly NeutralInstr[]): NeutralInstr[] => [
  ...asEq(...value),
  ...asEq(...held),
  { op: "object.same" },
];

/**
 * The canonical `block { loop { body } }`: in `body`, `br 1` leaves the loop and `br 0` repeats it. One copy for the
 * native runtime bodies and (#3269) the codegen loop drivers (`codegen/statements/shared.ts` re-exports it).
 */
export function blockLoop<I extends LoweredInstr>(body: I[]): BlockLoop<I> {
  return { op: "block", blockType: { kind: "empty" }, body: [{ op: "loop", blockType: { kind: "empty" }, body }] };
}

/**
 * The locals of one ordered table: `locals` lists the definitions in table
 * order, and `at[key]` is each one's local index, counting from `base`. One
 * table keeps a body's slot indices and its declared locals from drifting apart.
 */
export function localSlotTable<K extends string>(
  base: number,
  table: { readonly [P in K]: LocalDef },
): { readonly at: Readonly<Record<K, number>>; readonly locals: LocalDef[] } {
  const keys = Object.keys(table) as K[];
  const at = {} as Record<K, number>;
  keys.forEach((key, offset) => {
    at[key] = base + offset;
  });
  return { at, locals: keys.map((key) => table[key]) };
}

/** The code in one block: a `br 0` in it, such as {@link miss}, leaves it. */
export const block = (body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: { kind: "empty" }, body });
export const miss = { op: "br_if", depth: 0 } as const;
export const eqz = { op: "i32.eqz" } as const;
/** Leaves the block unless the two objects on the stack are the same. */
export const unlessSame: readonly NeutralInstr[] = [{ op: "object.same" }, eqz, miss];
