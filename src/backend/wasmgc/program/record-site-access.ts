// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Named reads and writes at sites that meet compact records. A site first tries the slots that the constructors of the
 * module give its key: one key comparison proves the property and its place. Then it asks its cache (`record-site-cache`).
 * Every other receiver takes the original call, with the original operands.
 */
import { ifEmpty, localGet as get, localTee as tee } from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import type { GlobalDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { field, loadValue, nullable, shapeKey, storeValue, type RecordLayout } from "./compact-record-storage.js";
import { globalLocals } from "./global-locals.js";
import { literalPropertyKey } from "./literal-property-key.js";
import {
  emptySite,
  fillOwnerSite,
  fillSite,
  readOwnerSite,
  readSite,
  sameChain,
  siteType,
  siteValue,
  slotValue,
  type SiteLocals,
  type SiteTypes,
} from "./record-site-cache.js";

type Children = (op: Instr, visit: (ops: Instr[]) => Instr[]) => Instr;
type Local = Extract<Instr, { op: "local.get" }>;
type Global = Extract<Instr, { op: "global.get" }>;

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
const empty = { kind: "empty" } as const;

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

function installCache(d: RecordLayout, module: Pick<PhysicalModuleStorage, "types" | "functions">): SiteTypes {
  const first = indexPhysicalTypes(module.types).entries.length;
  const fill = module.functions.length;
  const types: SiteTypes = { site: first, fill, fillOwner: fill + 1, chain: fill + 2, slot: fill + 3, value: fill + 4 };
  module.types.push(
    siteType(d),
    { kind: "func", params: [anyref, nullable(d.hashedString), nullable(first)], results: [i32] },
    { kind: "func", params: [nullable(first)], results: [i32] },
    { kind: "func", params: [nullable(d.record), i32], results: [anyref] },
    { kind: "func", params: [anyref, nullable(first)], results: [anyref] },
  );
  module.functions.push(
    fillSite(d, types, first + 1),
    fillOwnerSite(d, types, first + 1),
    sameChain(d, types, first + 2),
    slotValue(d, first + 3),
    siteValue(d, types, first + 4),
  );
  return types;
}

export function specializeRecordSites<M extends PhysicalModuleStorage>(
  mod: M,
  d: RecordLayout,
  targets: Accessors,
  layouts: readonly (readonly number[])[],
  children: Children,
): M {
  const signatures = indexPhysicalTypes(mod.types).entries;
  const functions = [...mod.functions],
    types = [...mod.types],
    globals: GlobalDef[] = [...mod.globals];
  const cache = installCache(d, { types, functions });
  const slotsOf = predictSlots(layouts);

  const isRead = (index: number) => index === targets.get || index === targets.fused;

  function shapeOf(base: Local, other: number, at: SiteLocals): Instr[] {
    return [
      base,
      { op: "ref.test", typeIdx: d.record },
      { op: "i32.eqz" },
      { op: "br_if", depth: other },
      base,
      { op: "ref.cast", typeIdx: d.record },
      tee(at.owner),
      field(d.record, d.offset),
      { op: "local.set", index: at.shape },
    ];
  }
  const literal = (key: Global): Instr[] => [key, { op: "ref.cast", typeIdx: d.hashedString }];
  const holds = (key: Global, slot: number, at: SiteLocals): Instr[] => [
    get(at.shape),
    shapeKey(d, slot),
    ...literal(key),
    { op: "ref.eq" },
  ];

  function read(base: Local, key: Global, original: Instr[], owned: boolean, at: SiteLocals): Instr {
    const index = globals.length;
    globals.push({
      name: "propertySite" + index,
      type: { kind: "ref", typeIdx: cache.site },
      mutable: false,
      init: emptySite(d, cache.site),
    });
    const fill = (funcIdx: number, found: number): Instr[] => [
      base,
      ...literal(key),
      { op: "global.get", index },
      { op: "call", funcIdx },
      ifEmpty([base, { op: "global.get", index }, { op: "call", funcIdx: cache.value }, { op: "br", depth: found }]),
    ];
    const hit: Instr = {
      op: "block",
      blockType: empty,
      body: [
        ...(owned ? readOwnerSite(d, cache, index, base.index, at) : []),
        ...shapeOf(base, 1, at),
        ...slotsOf(key.index).flatMap((slot): Instr[] => [
          ...holds(key, slot, at),
          ifEmpty([...loadValue(d, at.owner, slot), { op: "br", depth: 3 }]),
        ]),
        ...readSite(d, cache, index, at),
      ],
    };
    // Any other receiver than a record leaves the inner block at its first test.
    return {
      op: "block",
      blockType: { kind: "val", type: anyref },
      body: [
        { op: "block", blockType: empty, body: [hit, ...fill(cache.fill, 2)] },
        ...(owned ? fill(cache.fillOwner, 1) : []),
        ...original,
      ],
    };
  }

  // A key of the shape is a writable data property: every other attribute turns the record into an ordinary object.
  function write(base: Local, key: Global, value: Local, original: Instr[], at: SiteLocals): Instr {
    return {
      op: "block",
      blockType: { kind: "val", type: i32 },
      body: [
        {
          op: "block",
          blockType: empty,
          body: [
            ...shapeOf(base, 0, at),
            ...slotsOf(key.index).flatMap((slot): Instr[] => [
              ...holds(key, slot, at),
              ifEmpty([
                ...storeValue(d, at.owner, slot, value.index, "replace"),
                { op: "i32.const", value: 1 },
                { op: "br", depth: 2 },
              ]),
            ]),
          ],
        },
        ...original,
      ],
    };
  }

  function specialize(fn: WasmFunction, params: number): WasmFunction {
    const locals = [...fn.locals];
    let at: SiteLocals | undefined;
    const allocate = () => {
      const local = (name: string, type: ValType) => params + locals.push({ name, type }) - 1;
      return {
        owner: local("siteOwner", nullable(d.record)),
        shape: local("siteShape", nullable(d.shape)),
        site: local("site", nullable(cache.site)),
        cell: local("siteCell", nullable(d.propEntry)),
        value: local("siteValue", anyref),
      };
    };
    // Most functions have no site.
    let held: ReturnType<typeof globalLocals> | undefined;
    const globalsOf = () => (held ??= globalLocals(fn, (call) => isRead(physicalFunctionIndex(mod, call.funcIdx))));
    // The operands of a site are the last instructions emitted, each a plain push. The first may also save its value.
    function access(out: Instr[], op: Instr, ops: Instr[], i: number): Instr | undefined {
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
      const original = [base, ...operands.slice(1), op];
      const save: Instr[] = first.op === "local.tee" ? [{ op: "local.set", index: first.index }] : [];
      if (count === 4) {
        if (value?.op !== "local.get" || !slotsOf(key.index).length) return;
        out.length -= count;
        out.push(...save);
        return write(base, key, value, original, (at ??= allocate()));
      }
      out.length -= count;
      out.push(...save);
      return read(base, key, original, globalsOf().variable(base.index), (at ??= allocate()));
    }
    const memo = new WeakMap<Instr[], Instr[]>();
    function rewrite(ops: Instr[]): Instr[] {
      const known = memo.get(ops);
      if (known) return known;
      const out: Instr[] = [];
      memo.set(ops, out);
      for (const [i, op] of ops.entries()) out.push(access(out, op, ops, i) ?? children(op, rewrite));
      return out;
    }
    const body = rewrite(fn.body);
    return at ? { ...fn, locals, body } : fn;
  }

  for (const [i, fn] of mod.functions.entries()) {
    const signature = signatures[fn.typeIdx]?.definition;
    if (signature?.kind === "func") functions[i] = specialize(fn, signature.params.length);
  }
  return { ...mod, types, functions, globals };
}
