// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10523) Keep adjacent numeric field reads unboxed through a number projection. On a miss no JS
// operation has run yet. The original reads stay in source order and can run getters or throw.
import {
  block,
  i32Const as n,
  localGet as get,
  localSet as set,
  localTee as tee,
  miss,
  objectAs,
  objectIs,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  type CodeEntry,
  type PackedCode,
  type PackedStorage,
  withChangedLists,
} from "../../../wasm/physical/packed-code.js";
import { rowsBetween, writtenLocal } from "../../../wasm/physical/packed-lists.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { beforeLoop, type InvariantRead } from "./wide-record-loops.js";
import { calleeIn } from "../../../wasm/physical/validate-module.js";
import type { WideLayout } from "./wide-record-layout.js";

const flagBlock: NeutralInstr = { op: "block", blockType: { kind: "val", type: { kind: "i32" } }, body: [] };
interface Read {
  slot: number;
  raw: number;
  payload: number;
}

/** A boxed result can be omitted only if all its uses are projections or inside a failed projection's arm.
 * Count direct reads in a private else arm. Never discount a use in a shared list. */
function references(code: PackedCode, root: number) {
  const reads = new Map<number, number>(),
    shared = new Set<number>(),
    seen = new Set<number>();
  code.walk(root, (row) => {
    if (code.is(row, "local.get")) {
      const local = code.word(row, 0);
      reads.set(local, (reads.get(local) ?? 0) + 1);
    }
    for (const list of code.nestedIn(row)) {
      if (seen.has(list)) shared.add(list);
      seen.add(list);
    }
  });
  return (results: Read[], row: number, end: number) => {
    const remaining = new Map(results.map(({ raw }) => [raw, reads.get(raw)! - 1]));
    const flag = row < end && code.is(row, "local.set") ? code.word(row++, 0) : undefined;
    while (row < end) {
      if (flag !== undefined && (!code.is(row++, "local.get", flag) || row >= end)) break;
      if (!code.is(row, "if")) break;
      const arms = code.nestedIn(row++);
      const otherwise = arms[1];
      if (otherwise !== undefined && !shared.has(otherwise)) {
        for (let i = code.start(otherwise); i < code.end(otherwise); i++) {
          if (!code.is(i, "local.get")) continue;
          const local = code.word(i, 0);
          if (remaining.has(local)) remaining.set(local, remaining.get(local)! - 1);
        }
      }
      if (flag === undefined || arms.some((arm) => code.some(arm, (r) => writtenLocal(code, r) === flag))) break;
      if (row < end && code.is(row, "local.set") && code.word(row, 0) !== flag) row++;
    }
    return [...remaining.values()].every((count) => count === 0);
  };
}

/** A local receiver, immutable key and place, named Get and save. No intervening operations. */
function group(
  code: PackedCode,
  slotAt: (row: number) => number | undefined,
  projects: (row: number) => boolean,
  start: number,
  end: number,
) {
  if (!code.is(start, "local.get")) return;
  const owner = code.word(start, 0);
  const fields: Read[] = [];
  let row = start;
  while (
    row + 4 < end &&
    code.is(row, "local.get", owner) &&
    code.is(row + 1, "global.get") &&
    code.is(row + 2, "global.get") &&
    code.is(row + 4, "local.set")
  ) {
    const slot = slotAt(row + 3);
    if (slot === undefined) break;
    const raw = code.word(row + 4, 0);
    if (raw === owner || fields.some((f) => f.raw === raw)) return;
    fields.push({ slot, raw, payload: -1 });
    row += 5;
  }
  if (!fields.length) return;
  for (const field of fields) {
    if (row + 2 >= end || !code.is(row, "local.get", field.raw) || !projects(row + 1) || !code.is(row + 2, "local.set"))
      return;
    field.payload = code.word(row + 2, 0);
    row += 3;
  }
  for (let i = 1; i < fields.length; i++) if (row >= end || !code.is(row++, "i32.and")) return;
  return { owner, fields, row };
}

function direct(d: WideLayout, owner: number, fields: Read[]): NeutralInstr[] {
  const body: NeutralInstr[] = [get(owner), objectIs(d.record), { op: "i32.eqz" }, miss];
  const loaded = new Map<number, number>();
  for (const { slot, payload } of fields) {
    const previous = loaded.get(slot);
    if (previous !== undefined) body.push(get(previous), set(payload));
    else {
      body.push(get(owner), objectAs(d.record), recordGet(d.record, d.fixedField + slot));
      if (d.expected!.get(slot)!.kind === "i32")
        body.push(
          { op: "f64.convert_i32_s" },
          tee(payload),
          { op: "f64.const", value: -1073741824 },
          { op: "f64.lt" },
          miss,
        );
      else body.push(tee(payload), get(payload), { op: "f64.ne" }, miss);
    }
    for (const [key, value] of loaded) if (value === payload) loaded.delete(key);
    loaded.set(slot, payload);
  }
  return body;
}

export function projectExpectedFields(
  mod: PackedStorage,
  d: WideLayout,
  access: ReadonlyMap<number, number>,
  projection: number,
) {
  const { code } = mod;
  const callee = calleeIn(mod);
  const slotAt = (row: number) => access.get(callee(row) ?? -1);
  const projects = (row: number) => callee(row) === projection;
  const relevant = code.holding((row) => slotAt(row) !== undefined);
  const usesNumbers = code.holding(projects);
  const sought = (list: number) => relevant(list) && usesNumbers(list);
  const types = indexPhysicalTypes(mod.types).entries;
  return mod.functions.map((fn) => {
    if (!sought(fn.list)) return fn;
    const type = types[fn.typeIdx]?.definition;
    if (type?.kind !== "func") return fn;
    const locals = [...fn.locals];
    const candidates = new Map<number, InvariantRead>();
    let privateUses: ReturnType<typeof references> | undefined;
    const list = withChangedLists(code, fn.list, sought, (list, keep) => {
      const out: CodeEntry[] = [];
      const end = code.end(list);
      let start = code.start(list);
      while (start < end) {
        if (code.is(start, "loop")) {
          const read = candidates.get(code.nestedIn(start)[0]!);
          const hoisted = read && beforeLoop(code, start, read, type.params.length, locals);
          if (hoisted) {
            out.push(...hoisted);
            start++;
            continue;
          }
        }
        const hit = group(code, slotAt, projects, start, end);
        if (!hit || !(privateUses ??= references(code, fn.list))(hit.fields, hit.row, end)) {
          out.push(keep(start++));
          continue;
        }
        const { owner, fields, row } = hit;
        candidates.set(list, {
          owner,
          start,
          row,
          payloads: fields.map((f) => f.payload),
          guard: (first) =>
            direct(
              d,
              owner,
              fields.map((f, i) => ({ ...f, payload: first + i })),
            ),
        });
        const fast = block([...direct(d, owner, fields), n(1), { op: "br", depth: 1 }]);
        out.push({ of: flagBlock, nested: [code.add([fast, ...rowsBetween(start, hit.row)])] });
        start = hit.row;
      }
      return out;
    });
    return list === fn.list ? fn : { ...fn, list, locals };
  });
}
