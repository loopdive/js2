// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Named reads and writes at sites that meet compact records. A site first tries the slots that the constructors of the
 * module give its key: one key comparison proves the property and its place. Then it asks its cache (`record-site-cache`).
 * Every other receiver takes the original call, with the original operands.
 */
import { ifEmpty, localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { GlobalDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { MODULE_INIT_CHUNK_FUNCTION_PREFIX } from "../../../shared/module-init-chunk-plan.js";
import type { Children } from "./compact-record-sites.js";
import { loadValue, nullable, shapeKey, storeValue, type RecordLayout } from "./compact-record-storage.js";
import { globalLocals } from "./global-locals.js";
import { literalPropertyKey } from "./literal-property-key.js";
import {
  emptySite,
  fillOwnerSite,
  fillSite,
  missedRead,
  namedRead,
  sameChain,
  siteLocals,
  siteType,
  slotValue,
  type NamedRead,
  type SiteLocals,
  type SiteTypes,
  whenRecord,
} from "./record-site-cache.js";

type Local = Extract<NeutralInstr, { op: "local.get" }>;
type Global = Extract<NeutralInstr, { op: "global.get" }>;

interface Accessors {
  readonly get: number;
  /** The read whose third operand numbers a diagnostic instead of naming the receiver. */
  readonly fused: number;
  readonly set: number;
}

/** Test this many slots before asking the cache. More say nothing about the next receiver. */
const PREDICTED = 2;
const anyref = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;

/** The slots of each key over all constructors, the most frequent first. */
function predictSlots(layouts: readonly (readonly number[])[]) {
  const counts = new Map<number, Map<number, number>>();
  for (const keys of layouts)
    for (const [slot, key] of keys.entries()) {
      const slots = counts.get(key) ?? new Map<number, number>();
      counts.set(key, slots.set(slot, (slots.get(slot) ?? 0) + 1));
    }
  return (key: number) =>
    [...(counts.get(key) ?? [])]
      .sort((a, b) => b[1] - a[1])
      .slice(0, PREDICTED)
      .map(([slot]) => slot);
}

function installCache(
  d: RecordLayout,
  module: Pick<PhysicalModuleStorage<NeutralInstr>, "types" | "functions">,
): SiteTypes {
  const first = indexPhysicalTypes(module.types).entries.length;
  const fill = module.functions.length;
  const types: SiteTypes = { site: first, fill, chain: fill + 1, slot: fill + 2 };
  module.types.push(
    siteType(d),
    { kind: "func", params: [anyref, nullable(d.hashedString), nullable(first)], results: [i32] },
    { kind: "func", params: [nullable(first)], results: [i32] },
    { kind: "func", params: [nullable(d.record), i32], results: [anyref] },
  );
  module.functions.push(fillSite(d, types, first + 1), sameChain(d, types, first + 2), slotValue(d, first + 3));
  return types;
}

export function specializeRecordSites<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  d: RecordLayout,
  targets: Accessors,
  layouts: readonly (readonly number[])[],
  children: Children,
): M {
  const signatures = indexPhysicalTypes(mod.types).entries;
  const functions = [...mod.functions],
    types = [...mod.types],
    globals: GlobalDef<NeutralInstr>[] = [...mod.globals];
  const cache = installCache(d, { types, functions });
  const slotsOf = predictSlots(layouts);

  const isRead = (index: number) => index === targets.get || index === targets.fused;

  const holds = (key: Global, slot: number, at: SiteLocals): NeutralInstr[] => [
    get(at.shape),
    shapeKey(d, slot),
    key,
    { op: "object.same" },
  ];

  const newSite = (): Global => {
    const type = { kind: "ref", typeIdx: cache.site } as const;
    const init = emptySite(cache.site);
    return { op: "global.get", index: globals.push({ name: "propertySite", type, mutable: false, init }) - 1 };
  };
  let shared: Global | undefined;

  let owners: number | undefined;
  /** The `__fill_owner_site`, which only a site of a module variable needs. */
  const ownerFiller = () => (owners ??= functions.push(fillOwnerSite(d, cache, cache.site + 1)) - 1);

  const missedReads = new Map<string, number>();
  /** The `__missed_read` for sites that replace a call of `funcIdx`. */
  function missedReadOf(funcIdx: number, owned: boolean): number {
    const kind = `${funcIdx}:${owned}`;
    let index = missedReads.get(kind);
    if (index === undefined) {
      const signature = signatures[mod.functions[funcIdx]!.typeIdx]!.definition;
      if (signature.kind !== "func") throw new Error("A property read has no signature");
      const typeIdx = indexPhysicalTypes(types).entries.length;
      types.push({ ...signature, params: [...signature.params, nullable(cache.site)] });
      const fillers = owned ? { record: cache.fill, owner: ownerFiller() } : { record: cache.fill };
      index = functions.push(missedRead(d, cache, funcIdx, fillers, typeIdx)) - 1;
      missedReads.set(kind, index);
    }
    return index;
  }

  function read(key: Global, access: Omit<NamedRead, "site">, at: SiteLocals): NeutralInstr {
    const predicted = slotsOf(key.index).flatMap((slot): NeutralInstr[] => [
      ...holds(key, slot, at),
      ifEmpty([...loadValue(d, at.owner, slot), { op: "br", depth: 2 }]),
    ]);
    return namedRead(d, cache, { ...access, site: newSite() }, at, predicted);
  }

  // A key of the shape is a writable data property: every other attribute turns the record into an ordinary object.
  function write(base: Local, key: Global, value: Local, original: NeutralInstr[], at: SiteLocals): NeutralInstr {
    return {
      op: "block",
      blockType: { kind: "val", type: i32 },
      body: [
        ...whenRecord(
          d,
          base,
          at,
          slotsOf(key.index).flatMap((slot): NeutralInstr[] => [
            ...holds(key, slot, at),
            ifEmpty([
              ...storeValue(d, at.owner, slot, value.index, "replace"),
              { op: "i32.const", value: 1 },
              { op: "br", depth: 2 },
            ]),
          ]),
        ),
        ...original,
      ],
    };
  }

  function specialize(fn: WasmFunction<NeutralInstr>, params: number): WasmFunction<NeutralInstr> {
    const locals = [...fn.locals];
    let at: SiteLocals | undefined;
    // The code of a module outside of its functions and loops.
    let once = fn.name.startsWith(MODULE_INIT_CHUNK_FUNCTION_PREFIX);
    const allocate = () => {
      const table = siteLocals(d, cache, params + locals.length);
      locals.push(...table.locals);
      return table.at;
    };
    // Most functions have no site.
    let held: ReturnType<typeof globalLocals> | undefined;
    const globalsOf = () => (held ??= globalLocals(fn, (call) => isRead(physicalFunctionIndex(mod, call.funcIdx))));
    // The operands of a site are the last instructions emitted, each a plain push. The first may also save its value.
    function access(out: NeutralInstr[], op: NeutralInstr, ops: NeutralInstr[], i: number): NeutralInstr[] | undefined {
      if (op.op !== "call") return;
      const target = physicalFunctionIndex(mod, op.funcIdx);
      const count = target === targets.set ? 4 : isRead(target) ? 3 : 0;
      if (!count || out.length < count) return;
      const operands = out.slice(-count);
      const [first, named, value] = operands,
        receiver = operands[count - 1];
      if (first?.op !== "local.get" && first?.op !== "local.tee") return;
      const base: Local = { op: "local.get", index: first.index };
      const key = named?.op === "local.get" ? globalsOf().constant(ops, i, named.index) : named;
      if (key?.op !== "global.get") return;
      if (!literalPropertyKey(mod.globals[key.index], d.hashedString)) return;
      if (
        target === targets.fused
          ? receiver?.op !== "i32.const"
          : receiver?.op !== "local.get" || receiver.index !== base.index
      )
        return;
      const operandsOff = () => {
        out.length -= count;
        if (first.op === "local.tee") out.push({ op: "local.set", index: first.index });
        return [base, ...operands.slice(1)];
      };
      if (target === targets.set) {
        if (once || value?.op !== "local.get" || !slotsOf(key.index).length) return;
        return [write(base, key, value, [...operandsOff(), op], (at ??= allocate()))];
      }
      // A site that runs once needs no memory of its own, but its record must not become an ordinary object.
      if (once) return [...operandsOff(), (shared ??= newSite()), { op: "call", funcIdx: missedReadOf(target, false) }];
      const owned = globalsOf().variable(base.index);
      const missed = missedReadOf(target, owned);
      return [read(key, { base, operands: operandsOff(), original: op, owned, missed }, (at ??= allocate()))];
    }
    /** Rewrite the children of `op`. A loop runs its code more than once. */
    function nested(op: NeutralInstr): NeutralInstr {
      const before = once;
      once &&= op.op !== "loop";
      const result = children(op, rewrite);
      once = before;
      return result;
    }
    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    function rewrite(ops: NeutralInstr[]): NeutralInstr[] {
      const known = memo.get(ops);
      if (known) return known;
      const out: NeutralInstr[] = [];
      memo.set(ops, out);
      for (const [i, op] of ops.entries()) out.push(...(access(out, op, ops, i) ?? [nested(op)]));
      return out;
    }
    const body = rewrite(fn.body);
    return { ...fn, locals, body };
  }

  for (const [i, fn] of mod.functions.entries()) {
    const signature = signatures[fn.typeIdx]?.definition;
    if (signature?.kind === "func") functions[i] = specialize(fn, signature.params.length);
  }
  return { ...mod, types, functions, globals };
}
