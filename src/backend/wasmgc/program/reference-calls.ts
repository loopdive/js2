// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Who calls whom with references, and what each function may write, for `local-reference-facts.ts`. */
import type { FuncTypeDef, InvocationContextSlots } from "../../../wasm/model/module-records.js";
import type { PackedCode, PackedStorage } from "../../../wasm/physical/packed-code.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { type Argument, reference } from "./reference-proofs.js";
import { truthInput } from "./truthiness-profile.js";
import type { ReferenceTypes } from "./reference-types.js";

// Undefined means no relevant struct writes. Null means arbitrary effects.
// A specific write can affect any receiver compatible with its declared type.
export type StructWrite = { readonly type: number; readonly field: number };
type StructWrites = Set<StructWrite> | null | undefined;
const MAX_TRACKED_STRUCT_WRITES = 32;

function addStructWrite(writes: StructWrites, write: StructWrite): StructWrites {
  if (writes === null) return null;
  const next = writes ?? new Set<StructWrite>();
  next.add(write);
  return next.size <= MAX_TRACKED_STRUCT_WRITES ? next : null;
}

/** A call in `list`. */
export type Call = { readonly target: number; readonly list: number };
/** This call owns the argument facts that improve during analysis. */
export type Site = { readonly target: number; arguments?: Argument[] };

/** What one function contains. */
export interface Contents {
  readonly calls: ReadonlyMap<number, Call>;
  /** The lists that hold a store of a reference. */
  readonly referenceStores: ReadonlySet<number>;
  /** A shared list can have incoming edges other than the lexical predecessor. */
  readonly shared: ReadonlySet<number>;
  readonly optimize: boolean;
}

// (#9375) Most small functions have no nested lists, reference stores or calls with reference arguments.
// Only allocate collections for observations that are actually made. Empty answers are read-only.
const noLists: ReadonlySet<number> = new Set();
const noCalls: ReadonlyMap<number, Call> = new Map();
const noSites: ReadonlyMap<number, Site> = new Map();
const noContents: Contents = { calls: noCalls, referenceStores: noLists, shared: noLists, optimize: false };
const notFollowed = { sites: noSites, lists: noLists };

/** Visits each row at and below `root` with its list, once. Answers the lists that several instructions there share. */
function visitLists(code: PackedCode, root: number, visit: (row: number, list: number) => void): ReadonlySet<number> {
  let shared: Set<number> | undefined;
  let lists: Set<number> | undefined;
  const enqueue = (inner: number) => {
    lists ??= new Set();
    if (lists.has(inner)) (shared ??= new Set()).add(inner);
    else lists.add(inner);
    return false;
  };
  function scan(list: number) {
    const end = code.end(list);
    for (let row = code.start(list); row < end; row++) {
      visit(row, list);
      code.someNested(row, enqueue);
    }
  }
  scan(root);
  // A list cannot contain itself. The live iterator picks up descendants after all their siblings.
  if (lists) for (const list of lists) scan(list);
  return shared ?? noLists;
}

// Each function can gain at most MAX_TRACKED_STRUCT_WRITES entries and
// then become unknown. Reverse edges propagate through recursive groups
// without recursion or a cutoff that could leave optimistic summaries.
function spreadWrites(writes: StructWrites[], callers: readonly ReadonlySet<number>[]) {
  const pending = new Set<number>();
  for (const [id, effect] of writes.entries()) if (effect !== undefined) pending.add(id);
  // One live iterator also visits entries requeued after deletion.
  for (const target of pending) {
    pending.delete(target);
    const effect = writes[target];
    if (effect === undefined) continue;
    for (const caller of callers[target]!) {
      const previous = writes[caller];
      if (previous === null) continue;
      const size = previous?.size;
      let merged: StructWrites = previous;
      if (effect === null) merged = null;
      else
        for (const write of effect) {
          merged = addStructWrite(merged, write);
          if (merged === null) break;
        }
      if (merged === null || merged?.size !== size) {
        writes[caller] = merged;
        pending.add(caller);
      }
    }
  }
}

// Populations are complete before analysis. An unvisited call (e.g. in a
// shared body or EH arm) still contributes the declared parameter floors.
export function callGraph(
  mod: PackedStorage & { invocationContext?: InvocationContextSlots },
  signatures: readonly (FuncTypeDef | undefined)[],
  { writesReference, booleanLayout }: ReferenceTypes,
) {
  const { code } = mod;
  const exposed = new Set<number>();
  const index = (id: number) => physicalFunctionIndex(mod, id);
  const demand = mod.invocationContext?.booleanDemand;
  const check = demand && index(demand.check);
  const type = check !== undefined && truthInput(signatures[check]) ? booleanLayout() : undefined;
  const truth = type !== undefined && check !== undefined ? { check, type } : undefined;
  for (const { desc } of mod.exports) if (desc.kind === "func") exposed.add(index(desc.index));
  if (mod.startFuncIdx !== undefined) exposed.add(index(mod.startFuncIdx));
  for (const elem of mod.elements) for (const id of elem.funcIndices) exposed.add(index(id));
  for (const id of mod.declaredFuncRefs) exposed.add(index(id));
  for (const { init } of mod.globals)
    for (const op of init) if (op.op === "function.value") exposed.add(index(op.function));

  const callers: Set<number>[] = mod.functions.map(() => new Set());
  const writes: StructWrites[] = [];
  const writesByType = new Map<number, Map<number, StructWrite>>();
  function internWrite(type: number, field: number): StructWrite {
    let row = writesByType.get(type);
    if (!row) writesByType.set(type, (row = new Map()));
    let write = row.get(field);
    if (!write) row.set(field, (write = { type, field }));
    return write;
  }

  const contents = mod.functions.map(({ list: body }, owner): Contents => {
    let calls: Map<number, Call> | undefined;
    let referenceStores: Set<number> | undefined;
    let writesHere: StructWrites;
    let accesses = 0;
    let hasTest = false;
    const shared = visitLists(code, body, (row, list) => {
      switch (code.name(row)) {
        case "call":
        case "return_call": {
          const target = index(code.word(row, 0));
          callers[target]!.add(owner);
          if (target === truth?.check && code.name(row) === "call") hasTest = true;
          (calls ??= new Map()).set(row, { target, list });
          break;
        }
        case "function.value":
          exposed.add(index(code.word(row, 0)));
          break;
        case "call_indirect":
        case "return_call_indirect":
        case "function.call":
        case "function.tail_call":
          writesHere = null;
          break;
        case "record.set": {
          accesses++;
          const [type, field] = [code.word(row, 0), code.word(row, 1)];
          if (!writesReference(type, field)) break;
          (referenceStores ??= new Set()).add(list);
          writesHere = addStructWrite(writesHere, internWrite(type, field));
          break;
        }
        case "record.get":
          accesses++;
          break;
        case "object.is_null":
        case "object.is":
        case "object.same":
          hasTest = true;
      }
    });
    writes[owner] = writesHere;
    const optimize = hasTest || accesses > 1;
    if (!calls && !referenceStores && !shared.size && !optimize) return noContents;
    return { calls: calls ?? noCalls, referenceStores: referenceStores ?? noLists, shared, optimize };
  });
  const argumentTypes = signatures.map((sig, id) =>
    !exposed.has(id) && !mod.functions[id]!.exported && sig?.params.some((p) => reference(p)) ? sig.params : undefined,
  );
  const incoming: Site[][] = mod.functions.map(() => []);
  /** Per function its sites by row, and the lists that hold one. */
  const followed = contents.map(({ calls }) => {
    if (!calls.size) return notFollowed;
    const sites = new Map<number, Site>();
    const lists = new Set<number>();
    for (const [row, { target, list }] of calls) {
      if (!argumentTypes[target]) continue;
      const site = { target };
      sites.set(row, site);
      lists.add(list);
      incoming[target]!.push(site);
    }
    return { sites, lists };
  });

  spreadWrites(writes, callers);
  return { truth, contents, followed, incoming, callers, argumentTypes, structWrites: writes };
}
