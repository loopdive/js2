// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { localGet as get, nullableRef } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  DISTINCT_RECORD_INITIALIZER,
  FRESH_RECORD_OPERANDS,
  FRESH_RECORD_VALUES,
  SHARED_RECORD_INITIALIZER,
} from "../../../shared/contracts/ordinary-record-layout.js";
import { walkChildren, withBody } from "../../../wasm/model/instruction-walk.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import { contains, mayContain, rowsOf, seek, siteAt } from "../../../wasm/physical/code-columns.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { literalOperands } from "./receiver-helper-sites.js";
import { guardExistingRecord } from "./compact-record-access.js";
import { loadValue, recordSlots, RECORD_WIDTH, type RecordLayout } from "./compact-record-storage.js";

type Children = (op: NeutralInstr, visit: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr;
const empty = { kind: "empty" } as const;
const width = 5;

// The fused getter takes a receiver local, an immutable string global and a diagnostic index.
// Constructor order predicts the positions. Only exact live key identities authorize direct loads.
function readGroup(ops: NeutralInstr[], start: number, receiver: number, fused: number, layouts: readonly number[][]) {
  const reads: { key: Extract<NeutralInstr, { op: "global.get" }>; save: NeutralInstr }[] = [];
  for (let i = start; i < ops.length && reads.length < RECORD_WIDTH; i += width) {
    const base = ops[i],
      key = ops[i + 1],
      call = ops[i + 3],
      save = ops[i + 4];
    if (
      base?.op !== "local.get" ||
      base.index !== receiver ||
      key?.op !== "global.get" ||
      ops[i + 2]?.op !== "i32.const" ||
      call?.op !== "call" ||
      call.funcIdx !== fused ||
      save?.op !== "local.set"
    )
      break;
    reads.push({ key, save });
    if (save.index === receiver) break;
  }
  if (reads.length < 2) return;
  const layout = layouts.find((keys) => reads.every(({ key }) => keys.includes(key.index)));
  if (layout) return reads.map(({ key, save }) => ({ key, save, slot: layout.indexOf(key.index) }));
}

export function groupRecordReads(
  fn: WasmFunction<NeutralInstr>,
  arity: number,
  mod: Pick<PhysicalModuleStorage<NeutralInstr>, "globals">,
  d: RecordLayout,
  fused: number,
  layouts: readonly number[][],
  children: Children,
): WasmFunction<NeutralInstr> {
  const owner = arity + fn.locals.length;
  const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  let used = false;
  function rewrite(ops: NeutralInstr[]): NeutralInstr[] {
    const cached = memo.get(ops);
    if (cached) return cached;
    const out: NeutralInstr[] = [];
    memo.set(ops, out);
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]!;
      if (op.op === "local.get" && ops[i + width + 3]?.op === "call") {
        const group = readGroup(ops, i, op.index, fused, layouts);
        if (group?.every(({ key }) => literalPropertyKey(mod.globals[key.index], d.hashedString)) && !forcesMiss()) {
          const end = i + width * group.length;
          // Even a miss on the last key must run the first getter exactly once, in source order.
          const checks = guardExistingRecord(
            d,
            op.index,
            owner,
            group.map(({ key, slot }) => ({ key, position: slot })),
          );
          for (const { save, slot } of group) checks.push(...loadValue(d, owner, slot), save);
          checks.push({ op: "br", depth: 1 });
          out.push({
            op: "block",
            blockType: empty,
            body: [{ op: "block", blockType: empty, body: checks }, ...ops.slice(i, end)],
          });
          used = true;
          i = end - 1;
          continue;
        }
      }
      out.push(children(op, rewrite));
    }
    return out;
  }
  const body = rewrite(fn.body);
  return used ? { ...fn, locals: [...fn.locals, { name: "readGroupOwner", type: nullableRef(d.record) }], body } : fn;
}

/** Constructor and initializer order only predict the slot. Neither the
 * writes nor the local definitions used to find their keys need dominate. */
export function compactReadPositions(
  mod: PhysicalModuleStorage<NeutralInstr>,
  d: RecordLayout,
  layouts: readonly number[][],
) {
  const constructors = new Map<number, number[]>();
  const confirmed = new Map<number, number[]>();
  const initializers = new Map<number, number[]>();
  const appends = new Map<number, number[]>();
  const singleAppends = new Map<number, number[]>();
  const observe = (evidence: Map<number, number[]>, key: number, position: number) => {
    const row = evidence.get(key) ?? Array<number>(RECORD_WIDTH).fill(0);
    row[position]++;
    evidence.set(key, row);
  };
  for (const keys of layouts) keys.forEach((key, position) => observe(constructors, key, position));

  const matches = directCallMatcher(mod);
  const initializing = seek([], mod, { calls: d.initializers });
  for (const fn of mod.functions) {
    const rows = rowsOf(fn.body, initializing);
    if (!rows.length) continue;
    const literalOf = literalOperands(fn);
    for (const row of rows) {
      const { ops, i, op } = siteAt(row);
      const mode = d.initializers.find((target) => matches(op, target));
      if (mode === undefined) continue;
      const width =
        FRESH_RECORD_VALUES[mode === d.records?.fresh ? DISTINCT_RECORD_INITIALIZER : SHARED_RECORD_INITIALIZER].length;
      const first = i - FRESH_RECORD_OPERANDS - 1;
      if (
        first < 1 ||
        ops[i - 1]?.op !== "i32.const" ||
        !ops
          .slice(first, i - 1)
          .every((arg) => arg.op === "local.get" || arg.op === "global.get" || arg.op === "object.null")
      )
        continue;
      const keys = ops.slice(first, first + width).map(literalOf);
      // One unknown key leaves the positions of the others without evidence.
      if (
        !keys.every((key): key is number => key !== undefined && literalPropertyKey(mod.globals[key], d.hashedString))
      )
        continue;
      const evidence = layouts.some((layout) => keys.every((key, position) => layout[position] === key))
        ? confirmed
        : initializers;
      keys.forEach((key, position) => observe(evidence, key, position));
    }
  }
  const majority = (row: readonly number[] | undefined) => {
    if (row === undefined) return;
    const best = Math.max(...row);
    if (best * 2 > row.reduce((sum, votes) => sum + votes, 0)) return row.indexOf(best);
  };
  return {
    initialPosition(key: number) {
      const rows = [confirmed.get(key), constructors.get(key), initializers.get(key)];
      const positions = recordSlots.filter((position) => rows.some((row) => row?.[position]));
      return positions.length === 1 ? positions[0] : undefined;
    },
    observeAppend: (key: number, position: number, grouped: boolean) =>
      observe(grouped ? appends : singleAppends, key, position),
    position(key: number) {
      // A matching full prefix corroborates constructor order. A lone
      // initializer may target a different object, and an append guess may
      // come from an initializing write. Keep their evidence separate.
      return (
        majority(confirmed.get(key)) ??
        majority(constructors.get(key) ?? initializers.get(key) ?? appends.get(key) ?? singleAppends.get(key))
      );
    },
  };
}

export function compactSlotRead(d: RecordLayout, receiver: number, owner: number, key: NeutralInstr, position: number) {
  return [...guardExistingRecord(d, receiver, owner, [{ key, position }]), ...loadValue(d, owner, position)];
}

function slotReader(d: RecordLayout, fused: number, position: number, typeIdx: number): WasmFunction<NeutralInstr> {
  const owner = 3;
  return {
    name: "__read_compact_slot_" + position,
    typeIdx,
    exported: false,
    locals: [{ name: "owner", type: nullableRef(d.record) }],
    body: [
      {
        op: "block",
        blockType: empty,
        body: [...compactSlotRead(d, 0, owner, get(1), position), { op: "return" }],
      },
      get(0),
      get(1),
      get(2),
      { op: "call", funcIdx: fused },
    ],
  };
}

/** After other specializations, select the remaining repeated literal reads.
 * Sharing the Wasm helper by ordinal bounds code size independently of sites. */
export function specializeSingleRecordReads<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  d: RecordLayout,
  fused: number,
  prediction: ReturnType<typeof compactReadPositions>,
  children: Children,
  publish?: (target: number, position: number) => void,
): M {
  const match = directCallMatcher(mod);
  const scanned = new WeakSet<NeutralInstr[]>();
  const sites = new WeakMap<NeutralInstr[], Map<number, { key: number; position: number }>>();
  const counts = new Map<number, number>();
  const grouped = (op: NeutralInstr) => {
    const guard = op.op === "block" && op.body[0];
    const test = guard && guard.op === "block" && guard.body[1];
    // The full group already tried the same receiver. Its original slow
    // calls must remain a useful escape instead of repeating record guards.
    return test && test.op === "object.is" && test.type === d.record;
  };
  const reads = seek([], mod, { calls: [fused] });
  const scan = (ops: NeutralInstr[]) => {
    if (scanned.has(ops) || !mayContain(ops, reads)) return;
    scanned.add(ops);
    for (const [i, op] of ops.entries()) {
      if (!grouped(op)) walkChildren(op, scan);
      if (!match(op, fused) || ops[i - 3]?.op !== "local.get" || ops[i - 1]?.op !== "i32.const") continue;
      const key = ops[i - 2];
      if (key?.op !== "global.get") continue;
      if (!literalPropertyKey(mod.globals[key.index], d.hashedString)) continue;
      const position = prediction.position(key.index);
      if (position === undefined || forcesMiss()) continue;
      const row = sites.get(ops) ?? new Map();
      sites.set(ops, row.set(i, { key: key.index, position }));
      counts.set(key.index, (counts.get(key.index) ?? 0) + 1);
    }
  };
  for (const [i, fn] of mod.functions.entries()) if (i !== fused && contains(fn.body, reads)) scan(fn.body);
  if (![...counts.values()].some((count) => count >= 2)) return mod;

  const helpers = new Map<number, number>();
  const extra: WasmFunction<NeutralInstr>[] = [];
  const typeIdx = mod.functions[fused]!.typeIdx;
  const helper = (position: number) => {
    const existing = helpers.get(position);
    if (existing !== undefined) return existing;
    const target = mod.functions.length + extra.length;
    extra.push(slotReader(d, fused, position, typeIdx));
    helpers.set(position, target);
    publish?.(target, position);
    return target;
  };
  const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  const rewrite = (ops: NeutralInstr[]) => {
    if (!mayContain(ops, reads)) return ops;
    const cached = memo.get(ops);
    if (cached) return cached;
    const row = sites.get(ops);
    const out: NeutralInstr[] = [];
    memo.set(ops, out);
    for (const [i, op] of ops.entries()) {
      const site = row?.get(i);
      if (site && (counts.get(site.key) ?? 0) >= 2) out.push({ op: "call", funcIdx: helper(site.position) });
      else out.push(grouped(op) ? op : children(op, rewrite));
    }
    return out;
  };
  const functions = mod.functions.map((fn, i) =>
    i === fused || !contains(fn.body, reads) ? fn : withBody(fn, rewrite(fn.body)),
  );
  return extra.length ? { ...mod, functions: [...functions, ...extra] } : mod;
}
