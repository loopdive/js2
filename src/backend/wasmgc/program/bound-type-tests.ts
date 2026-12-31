// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { type CodeEntry, innerFirstLists, type Packed, type PackedCode } from "../../../wasm/physical/packed-code.js";

const EMPTY = { kind: "empty" } as const;
const isRead = (op: string | undefined) => op === "local.get" || op === "global.get";

/** The kind of what the block in `row` leaves, if there is a block. */
function blockType(code: PackedCode, row: number) {
  const part = code.part(row);
  return part?.op === "block" ? part.blockType : undefined;
}

/** The list in the block of `row`, if that reads a bound method and binds it only where there is none. */
function bound(code: PackedCode, row: number): number | undefined {
  const type = blockType(code, row);
  if (type?.kind !== "val" || type.type.kind !== "eqref") return undefined;
  const list = code.nestedIn(row)[0]!;
  const [start, end] = [code.start(list), code.end(list)];
  const length = end - start;
  if (length !== 10 && length !== 11) return undefined;
  const names = Array.from({ length }, (_, at) => code.name(start + at));
  const [read, field, save, skip, base, key, diagnostic, slot, call] = names.slice(-9);
  // Only the original five-operand binder tail may be deferred. Keep the
  // local.tee that records the raw (possibly null) value for other consumers.
  return field === "record.get" &&
    code.word(end - 8, 1) === PROP_ENTRY_FIELD.value &&
    save === "local.tee" &&
    skip === "br_on_non_null" &&
    code.word(end - 6, 0) === 0 &&
    isRead(base) &&
    key === "global.get" &&
    (diagnostic === "i32.const" || diagnostic === "local.get") &&
    slot === "i32.const" &&
    call === "call" &&
    isRead(names[0]) &&
    (length === 10 ? read === "record.get" : names[1] === "i32.const" && read === "sequence.get")
    ? list
    : undefined;
}

/**
 * The first guard of the block in `row`: its rows from the list of the innermost block that begins with it, and the
 * lists around it from the outside in.
 */
function firstGuard(code: PackedCode, row: number, method: number) {
  const around: number[] = [];
  let type = blockType(code, row);
  let isEmpty = false;
  for (let head = row; type && type.kind !== "type" && around.length < 4; type = blockType(code, head)) {
    isEmpty = type.kind === "empty";
    const list = code.nestedIn(head)[0]!;
    around.push(list);
    head = code.start(list);
    if (code.isEmpty(list)) break;
  }
  const list = around.pop();
  if (list === undefined || !isEmpty || code.end(list) - code.start(list) < 4) return undefined;
  const [get, test, invert, fail] = [0, 1, 2, 3].map((at) => code.start(list) + at) as [number, number, number, number];
  return code.is(get, "local.get", method) &&
    code.name(test) === "object.is" &&
    code.word(test, 0) >= 0 &&
    code.is(invert, "i32.eqz") &&
    code.is(fail, "br_if", 0)
    ? { list, around, get, test, invert }
    : undefined;
}

/**
 * Defers the call that binds the method, the last five rows of the list `binder`, from the block in `row` into the guard
 * that tests the method. Answers whether it could.
 *
 * The inliner first pushes the remaining arguments, then pops the frame in reverse order. No user operation, global
 * read, exceptional edge or observation of the method result may cross the deferred call.
 */
function defer(code: PackedCode, row: number, end: number, binder: number): boolean {
  const nameAt = (at: number) => (at < end ? code.name(at) : undefined);
  let next = row + 1;
  while (nameAt(next) === "local.get") next++;
  const methodAt = next + (next - row - 1);
  if (nameAt(methodAt) !== "local.set") return false;
  const method = code.word(methodAt, 0);
  const writes = new Set<number>();
  while (nameAt(next) === "local.set") {
    const local = code.word(next++, 0);
    if (writes.has(local)) return false;
    writes.add(local);
  }
  const binderEnd = code.end(binder);
  const fallback = [5, 4, 3, 2, 1].map((back) => binderEnd - back);
  if (methodAt >= next || next >= end) return false;
  if (fallback.some((at) => code.name(at) === "local.get" && writes.has(code.word(at, 0)))) return false;
  const guard = firstGuard(code, next, method);
  if (!guard) return false;

  // A test for a declared type succeeds only for a non-null payload. A non-null
  // mismatch uses the original miss directly. On null, bind once and rejoin
  // the same guard with the bound value in the original method local.
  const { list, around, get, test, invert } = guard;
  const exit: NeutralInstr = { op: "br_if", depth: 1 };
  const guarded = code.add([
    get,
    test,
    { op: "br_if", depth: 0 },
    get,
    { op: "object.is_null" },
    invert,
    exit,
    ...fallback,
    { op: "local.tee", index: method },
    test,
    invert,
    exit,
  ]);
  const block: NeutralInstr = { op: "block", blockType: EMPTY, body: [] };
  // Others can have the same lists, so what changes becomes a list of its own.
  let inner = code.add([{ of: block, nested: [guarded] }, ...code.rowsOf(list).slice(4)]);
  for (const outer of around.reverse()) {
    const [first, ...rest] = code.rowsOf(outer);
    const entries: CodeEntry[] = [{ of: first!, nested: [inner] }, ...rest];
    inner = code.add(entries);
  }
  code.setNested(next, [inner]);
  code.setNested(row, [code.add(code.rowsOf(binder).slice(0, -6))]);
  return true;
}

/** Where a guard tests the type of a method that was just bound, tests it first and binds it only if that fails. */
export function fuseBoundTypeTests<M extends PhysicalModuleStorage<NeutralInstr>>(mod: Packed<M>): Packed<M> {
  const { code } = mod;
  for (const list of innerFirstLists(mod))
    for (let row = code.start(list); row < code.end(list); row++) {
      const binder = bound(code, row);
      if (binder !== undefined) defer(code, row, code.end(list), binder);
    }
  return mod;
}
