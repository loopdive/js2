// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Named reads and writes at sites that meet compact records. A site first tries the slots that the constructors of the
 * module give its key: one key comparison proves the property and its place. Then it asks its cache (`record-site-cache`).
 * Every other receiver takes the original call, with the original operands. This pass finds the sites, and
 * `record-site-code.ts` writes their code.
 */
import type { ValType } from "../../../wasm/model/instructions.js";
import type { GlobalDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { nullable, type RecordLayout } from "./compact-record-storage.js";
import { globalLocals } from "./global-locals.js";
import { literalPropertyKey } from "./literal-property-key.js";
import {
  emptySite,
  fillOwnerSite,
  fillSite,
  sameChain,
  siteType,
  siteValue,
  slotValue,
  type SiteTypes,
} from "./record-site-cache.js";
import { type LocalRead, type NamedAccess, namedRead, namedWrite, type SiteLocals } from "./record-site-code.js";

type Children = (op: NeutralInstr, visit: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr;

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

interface Caches {
  readonly types: SiteTypes;
  /** The functions of the caches. Only a site of a module variable needs the last one. */
  functions(owned: boolean): WasmFunction<NeutralInstr>[];
}

/** Add the types of the caches to `types`. Their functions start at index `first`. */
function siteCaches(d: RecordLayout, types: PhysicalModuleStorage<NeutralInstr>["types"], first: number): Caches {
  const site = indexPhysicalTypes(types).entries.length;
  const [filler, chain, slot, value] = [site + 1, site + 2, site + 3, site + 4];
  types.push(
    siteType(d),
    { kind: "func", params: [anyref, nullable(d.hashedString), nullable(site)], results: [i32] },
    { kind: "func", params: [nullable(site)], results: [i32] },
    { kind: "func", params: [nullable(d.record), i32], results: [anyref] },
    { kind: "func", params: [anyref, nullable(site)], results: [anyref] },
  );
  const t: SiteTypes = {
    site,
    fill: first,
    chain: first + 1,
    slot: first + 2,
    value: first + 3,
    fillOwner: first + 4,
  };
  return {
    types: t,
    functions: (owned) => [
      fillSite(d, t, filler),
      sameChain(d, t, chain),
      slotValue(d, slot),
      siteValue(d, t, value),
      ...(owned ? [fillOwnerSite(d, t, filler)] : []),
    ],
  };
}

type Call = Extract<NeutralInstr, { op: "call" }>;

/** The operands of a site are the last instructions emitted, each a plain push. The first may also save its value. */
function operandsOf(out: readonly NeutralInstr[], count: number) {
  if (out.length < count) return;
  const operands = out.slice(-count);
  const first = operands[0]!;
  if (first.op !== "local.get" && first.op !== "local.tee") return;
  const base: LocalRead = { op: "local.get", index: first.index };
  const saved: NeutralInstr[] = first.op === "local.tee" ? [{ op: "local.set", index: first.index }] : [];
  return { base, saved, rest: operands.slice(1), named: operands[1]!, value: operands[2]!, last: operands.at(-1)! };
}

export function specializeRecordSites<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  d: RecordLayout,
  targets: Accessors,
  layouts: readonly (readonly number[])[],
  children: Children,
): M {
  const signatures = indexPhysicalTypes(mod.types).entries;
  const types = [...mod.types],
    globals: GlobalDef<NeutralInstr>[] = [...mod.globals];
  const caches = siteCaches(d, types, mod.functions.length);
  const slotsOf = predictSlots(layouts);
  const isRead = (call: Call) => {
    const target = physicalFunctionIndex(mod, call.funcIdx);
    return target === targets.get || target === targets.fused;
  };
  let owners = false;

  function newSite(): number {
    const site = caches.types.site;
    const type = { kind: "ref", typeIdx: site } as const;
    return globals.push({ name: "propertySite" + globals.length, type, mutable: false, init: emptySite(d, site) }) - 1;
  }

  function specialize(fn: WasmFunction<NeutralInstr>, params: number): WasmFunction<NeutralInstr> {
    const locals = [...fn.locals];
    let at: SiteLocals | undefined;
    const allocate = () => {
      const local = (name: string, type: ValType) => params + locals.push({ name, type }) - 1;
      return {
        owner: local("siteOwner", nullable(d.record)),
        shape: local("siteShape", nullable(d.shape)),
        site: local("site", nullable(caches.types.site)),
        cell: local("siteCell", nullable(d.propEntry)),
        value: local("siteValue", anyref),
      };
    };
    // Most functions have no site.
    let held: ReturnType<typeof globalLocals> | undefined;
    const globalsOf = () => (held ??= globalLocals(fn, isRead));

    /** The code for the call `ops[i]`, whose operands leave `out`, or nothing if the call is no site. */
    function access(out: NeutralInstr[], ops: NeutralInstr[], i: number): NeutralInstr | undefined {
      const call = ops[i]!;
      if (call.op !== "call") return;
      const writes = physicalFunctionIndex(mod, call.funcIdx) === targets.set;
      if (!writes && !isRead(call)) return;
      const count = writes ? 4 : 3;
      const operands = operandsOf(out, count);
      if (!operands) return;
      const { base, saved, rest, named, value, last } = operands;
      const key = named.op === "local.get" ? globalsOf().constant(ops, i, named.index) : named;
      if (key?.op !== "global.get" || !literalPropertyKey(mod.globals[key.index], d.hashedString)) return;
      const diagnosed = physicalFunctionIndex(mod, call.funcIdx) === targets.fused;
      if (diagnosed ? last.op !== "i32.const" : last.op !== "local.get" || last.index !== base.index) return;
      const slots = slotsOf(key.index);
      if (writes && (value.op !== "local.get" || !slots.length)) return;
      out.splice(-count, count, ...saved);
      const site: NamedAccess = { base, key, slots, original: [base, ...rest, call], at: (at ??= allocate()) };
      if (writes) return namedWrite(d, site, (value as LocalRead).index);
      const owned = globalsOf().variable(base.index);
      owners ||= owned;
      return namedRead(d, caches.types, site, newSite(), owned);
    }

    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    function rewrite(ops: NeutralInstr[]): NeutralInstr[] {
      const known = memo.get(ops);
      if (known) return known;
      const out: NeutralInstr[] = [];
      memo.set(ops, out);
      for (const [i, op] of ops.entries()) out.push(access(out, ops, i) ?? children(op, rewrite));
      return out;
    }
    const body = rewrite(fn.body);
    return at ? { ...fn, locals, body } : fn;
  }

  const functions = mod.functions.map((fn) => {
    const signature = signatures[fn.typeIdx]?.definition;
    return signature?.kind === "func" ? specialize(fn, signature.params.length) : fn;
  });
  return { ...mod, types, functions: [...functions, ...caches.functions(owners)], globals };
}
