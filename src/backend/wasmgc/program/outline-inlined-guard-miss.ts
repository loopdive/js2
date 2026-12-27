// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { localGet, localSet } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { leaves } from "../../../wasm/model/branch-targets.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { openingBlock, type Packed, type PackedCode, withLocals } from "../../../wasm/physical/packed-code.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";

const MAX_OUTLINED = 4;
const MIN_MISS = 80;
const MAX_MISS = 1600;

/** The locals that `list` uses and those that it writes, in the order of the code, and how many instructions it has. */
function accesses(code: PackedCode, list: number) {
  const used = new Set<number>();
  const written = new Set<number>();
  let size = 0;
  code.walk(list, (row) => {
    size++;
    if (!code.isLocalAccess(row)) return;
    used.add(code.word(row, 0));
    if (!code.is(row, "local.get")) written.add(code.word(row, 0));
  });
  return { used, written, size };
}

/**
 * Whether `list` can read the value that `local` has before it. A nested write cannot initialize a sibling or enclosing
 * continuation. A straight-line write kills the incoming value on every following path.
 */
function readsIncoming(code: PackedCode, list: number, local: number): boolean {
  const pending = new Set([list]);
  for (const inner of pending)
    for (let row = code.start(inner); row < code.end(inner); row++) {
      if (code.isLocalAccess(row) && code.word(row, 0) === local) {
        if (code.is(row, "local.get")) return true;
        break;
      }
      for (const nested of code.nestedIn(row)) pending.add(nested);
    }
  return false;
}

/** Whether control can leave `list` other than behind its last instruction, or by an exception. */
function escapes(code: PackedCode, list: number): boolean {
  /** Per list, the fewest blocks it stands in: a branch leaves from there first. */
  const depths = new Map([[list, 0]]);
  for (const pending = [list]; pending.length; ) {
    const inner = pending.pop()!;
    const depth = depths.get(inner)!;
    for (let row = code.start(inner); row < code.end(inner); row++) {
      if (leaves(code.shallow(row), depth)) return true;
      for (const nested of code.nestedIn(row)) {
        if ((depths.get(nested) ?? Infinity) <= depth + 1) continue;
        depths.set(nested, depth + 1);
        pending.push(nested);
      }
    }
  }
  return false;
}

/** The region of `row` if it is an empty block that begins with an empty guard of at least three tests. */
function guardedRegion(code: PackedCode, row: number) {
  const region = code.shallow(row);
  if (region.op !== "block" || region.blockType.kind !== "empty") return undefined;
  const [list] = code.nestedIn(row) as Iterable<number>;
  const guard = openingBlock(code, list!)?.block;
  if (guard?.blockType.kind !== "empty") return undefined;
  const [read, tag, differs, leave] = guard.body;
  const commit = guard.body.at(-1);
  const isGuard =
    read?.op === "global.get" &&
    tag?.op === "i32.const" &&
    differs?.op === "i32.ne" &&
    leave?.op === "br_if" &&
    leave.depth === 0 &&
    commit?.op === "br" &&
    commit.depth === 1 &&
    guard.body.filter((op) => op.op === "br_if" && op.depth === 0).length >= 3;
  return isGuard ? list : undefined;
}

/**
 * Outline the original continuation of a guarded statement region only when this method is about to be copied. An empty
 * outer block and empty guard establish the stack boundary without moving the success exit or its tests.
 *
 * `origins` tells for each row of a changed function which row it was before.
 */
export function outlineInlinedGuardMisses<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: Packed<M>,
  selected: ReadonlySet<number>,
  retain: (owner: number, row: number) => boolean,
): { readonly module: Packed<M>; readonly origins: ReadonlyMap<number, number> } {
  const origins = new Map<number, number>();
  if (!selected.size || mod.imports.length) return { module: mod, origins };
  const { code } = mod;
  const entries = indexPhysicalTypes(mod.types).entries;
  const types = [...mod.types];
  const functions = [...mod.functions];
  let helpers = 0;
  for (const index of selected) {
    if (helpers >= MAX_OUTLINED) break;
    const fn = mod.functions[index]!;
    const sig = entries[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") continue;
    const arity = sig.params.length;
    const localType = (i: number) => sig.params[i] ?? fn.locals[i - arity]?.type;
    const rows = code.rowsOf(fn.list);
    for (const [at, regionRow] of rows.entries()) {
      const region = guardedRegion(code, regionRow);
      if (region === undefined) continue;
      const [guard, ...missRows] = code.rowsOf(region) as [number, ...number[]];
      const miss = code.add(missRows);
      const { used, written, size } = accesses(code, miss);
      if (size < MIN_MISS || size > MAX_MISS || escapes(code, miss)) continue;
      const isRetained = (row: number) => retain(index, row);
      if (missRows.some((row) => isRetained(row) || code.nestedIn(row).some((inner) => code.some(inner, isRetained))))
        continue;
      // A failure leaves a top-level region, so no enclosing handler can
      // observe local assignments before the original function unwinds.
      // On normal completion, restore every written value that can escape.
      const suffix = code.add(rows.slice(at + 1));
      const outputs = [...written].filter((i) => readsIncoming(code, suffix, i));
      if (outputs.length > 3) continue;
      // Each top-level write is reached on normal completion, because
      // branches cannot escape this region. A conditionally written output
      // still needs its previous value when that branch is not taken.
      const assigned = new Set<number>();
      for (const row of missRows)
        if (code.isLocalAccess(row) && !code.is(row, "local.get")) assigned.add(code.word(row, 0));
      const carried = new Set(outputs.filter((i) => !assigned.has(i)));
      const inputs = [...used].filter((i) => carried.has(i) || readsIncoming(code, miss, i));
      if (inputs.length > 8 || [...used].some((i) => localType(i) === undefined)) continue;
      const argumentsSet = new Set(inputs);
      const scratch = [...used].filter((i) => !argumentsSet.has(i));
      if (size < 8 * (inputs.length + outputs.length + 2)) continue;
      const map = new Map([...inputs, ...scratch].map((local, i) => [local, i]));
      const typeIdx = entries.length + helpers++;
      const helper = functions.length;
      types.push({
        kind: "func",
        params: inputs.map((i) => localType(i)!),
        results: outputs.map((i) => localType(i)!),
      });
      const list = withLocals(code, miss, (i) => map.get(i)!);
      code.extend(
        list,
        [],
        outputs.map((i) => localGet(map.get(i)!)),
      );
      functions.push({
        name: "__module_cold_chunk_inline_miss_" + index,
        exported: false,
        typeIdx,
        locals: scratch.map((i) => ({ name: fn.locals[i - arity]?.name ?? "argument_" + i, type: localType(i)! })),
        list,
      });
      const restored = outputs.map(localSet).reverse();
      const hit = code.add([guard, ...inputs.map(localGet), { op: "call", funcIdx: helper }, ...restored]);
      const body = code.add([...rows.slice(0, at), { of: regionRow, nested: [hit] }, ...rows.slice(at + 1)]);
      const hotLocals = [...accesses(code, body).used].filter((i) => i >= arity);
      const hotMap = new Map(hotLocals.map((local, i) => [local, arity + i]));
      const copies = new Map<number, number>();
      functions[index] = {
        ...fn,
        locals: hotLocals.map((local) => fn.locals[local - arity]!),
        list: withLocals(code, body, (i) => hotMap.get(i) ?? i, copies),
      };
      for (const [from, to] of copies)
        for (const [i, row] of code.rowsOf(to).entries())
          origins.set(row, from === body ? rows[i]! : code.start(from) + i);
      break;
    }
  }
  return { module: helpers ? { ...mod, functions, types } : mod, origins };
}
