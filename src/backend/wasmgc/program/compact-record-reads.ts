// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { localGet as get, localTee, nullableRef } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import { SMALL_INTEGER, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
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
import { compactReadUpdates } from "./compact-read-updates.js";
import { predicateUndefinedSource } from "./predicate-entries.js";
import { readGroup } from "./compact-read-plan.js";
import type { NativeNumberSlots } from "./number-projection.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { literalOperands } from "./receiver-helper-sites.js";
import { setKeys } from "./operand-start.js";
import { guardExistingRecord } from "./compact-record-access.js";
import { loadValue, recordSlots, RECORD_WIDTH, type RecordLayout } from "./compact-record-storage.js";

type Children = (op: NeutralInstr, visit: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr;
const empty = { kind: "empty" } as const;

export function groupRecordReads(
  fn: WasmFunction<NeutralInstr>,
  arity: number,
  mod: PhysicalModuleStorage<NeutralInstr>,
  d: RecordLayout,
  fused: number,
  layouts: readonly number[][],
  children: Children,
  numbers?: NativeNumberSlots,
): WasmFunction<NeutralInstr> {
  const match = directCallMatcher(mod);
  let isUndefined: ReturnType<typeof predicateUndefinedSource> | undefined;
  let scratch = 0;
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
      if (op.op === "local.get" && (ops[i + 3]?.op === "call" || ops[i + 5]?.op === "call")) {
        const group = readGroup(ops, i, op.index, fused, layouts, match, numbers);
        if (
          group?.fields.every(({ key }) => literalPropertyKey(mod.globals[key.index], d.hashedString)) &&
          !forcesMiss()
        ) {
          const { fields } = group;
          // All miss edges precede writes to source locals, even on a late
          // type miss. The original code can replay exactly once in order.
          const checks = guardExistingRecord(d, op.index, owner, fields);
          const hit: NeutralInstr[] = [];
          let temps = 0;
          for (const { before, save, position, project } of fields) {
            hit.push(...before);
            const value = loadValue(d, owner, position);
            if (project) {
              const tmp = owner + ++temps;
              checks.push(
                ...value,
                localTee(tmp),
                { op: "object.is", type: SMALL_INTEGER },
                { op: "i32.eqz" },
                { op: "br_if", depth: 0 },
              );
              hit.push(get(tmp), save, ...project);
            } else hit.push(...value, save);
          }
          scratch = Math.max(scratch, temps);
          const updates = compactReadUpdates(
            ops,
            group,
            op.index,
            owner,
            d,
            match,
            (isUndefined ??= predicateUndefinedSource(mod, d.records?.undefinedGlobal)),
          );
          const end = updates?.end ?? group.end;
          checks.push(...hit, ...(updates?.hit ?? []), { op: "br", depth: 1 });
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
  if (!used) return fn;
  const locals = [...fn.locals, { name: "readGroupOwner", type: nullableRef(d.record) }];
  for (let i = 0; i < scratch; i++) locals.push({ name: "readGroupNumber" + i, type: { kind: "anyref" } });
  return { ...fn, locals, body };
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
    // Parameter appends have no local factory to establish the prefix.
    // Keep them as local hints, separate from module-wide layout votes.
    incoming: new Map<number, { helper: number; key: number }>(),
    initialPosition(key: number) {
      const rows = [confirmed.get(key), constructors.get(key), initializers.get(key)];
      const positions = recordSlots.filter((position) => rows.some((row) => row?.[position]));
      return positions.length === 1 ? positions[0] : (majority(confirmed.get(key)) ?? majority(constructors.get(key)));
    },
    observeAppend: (key: number, position: number, grouped: boolean) =>
      observe(grouped ? appends : singleAppends, key, position),
    // A validated initializer, or a store in the reader itself, can justify
    // trying a literal even if it has only one syntactic read (e.g. in a loop).
    independent(key: number) {
      return confirmed.has(key) || singleAppends.has(key);
    },
    position(key: number, firstWrite: boolean) {
      // A matching full prefix corroborates constructor order. A lone
      // initializer may target a different object, and an append guess may
      // come from an initializing write. Keep their evidence separate.
      return (
        majority(confirmed.get(key)) ??
        majority(constructors.get(key) ?? initializers.get(key)) ??
        (firstWrite && d.records?.fresh !== undefined
          ? FRESH_RECORD_VALUES[DISTINCT_RECORD_INITIALIZER].length
          : undefined) ??
        majority(appends.get(key) ?? singleAppends.get(key))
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
  // A parameter's first named Set can already be a guarded append.
  // Cache slots identify the edge even after copying the caller. The
  // receiver and key must still match the live shape on every read.
  const setter = d.records?.set;
  const reads = seek([], mod, { calls: [fused] });
  const writes = seek([], mod, { calls: [setter, ...Array.from(prediction.incoming.values(), (edge) => edge.helper)] });
  const keyOf = setKeys(mod);
  const firstWrite = (fn: WasmFunction<NeutralInstr>) => {
    if (setter === undefined) return;
    const rows = rowsOf(fn.body, writes);
    if (!rows.length) return;
    const literal = literalOperands(fn);
    for (const row of rows) {
      const { ops, i, op } = siteAt(row);
      if (match(op, setter)) {
        const key = literal(keyOf(ops, i));
        if (key !== undefined) return key;
        continue;
      }
      const slot = ops[i - 1];
      if (slot?.op !== "i32.const") continue;
      const edge = prediction.incoming.get(slot.value);
      if (edge && match(op, edge.helper)) return edge.key;
    }
  };
  const scan = (ops: NeutralInstr[], first: number | undefined) => {
    if (scanned.has(ops) || !mayContain(ops, reads)) return;
    scanned.add(ops);
    for (const [i, op] of ops.entries()) {
      if (!grouped(op)) walkChildren(op, (child) => scan(child, first));
      if (!match(op, fused) || ops[i - 3]?.op !== "local.get" || ops[i - 1]?.op !== "i32.const") continue;
      const key = ops[i - 2];
      if (key?.op !== "global.get") continue;
      if (!literalPropertyKey(mod.globals[key.index], d.hashedString)) continue;
      const position = prediction.position(key.index, key.index === first);
      if (position === undefined || forcesMiss()) continue;
      const row = sites.get(ops) ?? new Map();
      sites.set(ops, row.set(i, { key: key.index, position }));
      counts.set(
        key.index,
        (counts.get(key.index) ?? (key.index === first || prediction.independent(key.index) ? 1 : 0)) + 1,
      );
    }
  };
  for (const [i, fn] of mod.functions.entries())
    if (i !== fused && contains(fn.body, reads)) scan(fn.body, firstWrite(fn));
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
