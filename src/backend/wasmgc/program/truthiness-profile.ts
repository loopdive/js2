// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { anyValueTruth } from "../../../runtime/wasmgc/values/primitive-layouts.js";
import { rewriteChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import { SMALL_INTEGER, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";

const schema = "prepared-truthiness-v1";
export interface PreparedProfileIdentity {
  readonly sourceId: string;
  readonly sourceSha256: string;
  readonly unitId: string;
}
export interface TruthinessProfileSite extends PreparedProfileIdentity {
  readonly value: number;
}
export interface TruthinessProfile {
  readonly schema: typeof schema;
  readonly sites: readonly (TruthinessProfileSite & {
    readonly samples: number;
    readonly booleanSamples: number;
    readonly ordinarySamples?: number;
    readonly anyValueSamples?: number;
    readonly nullSamples?: number;
    readonly i31Samples?: number;
  })[];
}
export type TruthinessProfiling =
  | { readonly mode: "map" }
  | { readonly mode: "use"; readonly profile: TruthinessProfile };

type Sources = ReadonlyMap<string, Pick<TruthinessProfileSite, "sourceId" | "sourceSha256">>;
type Carrier = {
  readonly check: FuncHandle;
  readonly boxedBoolean: number;
  readonly ordinaryObject?: number;
  readonly anyValue?: number;
  readonly undefinedOnly?: true;
};
type FastCase = "boolean" | "ordinary" | "i31" | "anyValue";
type TruthPath = readonly [FastCase] | readonly ["ordinary", "anyValue"] | readonly ["anyValue", "ordinary"];
type Carriers = Readonly<Record<FastCase, number | undefined>> & Pick<Carrier, "undefinedOnly">;
type RankedSite = { readonly unitId: string; readonly value: number; readonly hits: number; readonly path: TruthPath };
type Options = { readonly sources: Sources; readonly ranked?: readonly RankedSite[] };
type Types = PhysicalModuleStorage<NeutralInstr>["types"];

const carriers = new WeakMap<Types, Carrier>();
const configurations = new WeakMap<Types, Options>();

export function recordTruthinessCarrier(types: Types, carrier: Carrier): void {
  carriers.set(types, carrier);
}
export function copyTruthinessProfile(from: Types, to: Types): void {
  const carrier = carriers.get(from);
  const options = configurations.get(from);
  if (carrier) carriers.set(to, carrier);
  if (options) configurations.set(to, options);
}

export function registerTruthinessProfile(types: Types, request: TruthinessProfiling, sources: Sources): void {
  if (request.mode === "map") {
    configurations.set(types, { sources });
    return;
  }
  if (request.mode !== "use" || request.profile.schema !== schema)
    throw new Error("Invalid Prepared truthiness profile");
  const rows = new Map<string, RankedSite>();
  for (const row of request.profile.sites) {
    const source = sources.get(row.unitId);
    if (!source || source.sourceId !== row.sourceId || source.sourceSha256 !== row.sourceSha256) continue;
    if (!Number.isSafeInteger(row.value) || row.value < 0 || !Number.isSafeInteger(row.samples) || row.samples < 0)
      throw new Error("Invalid Prepared truthiness sample");
    const { booleanSamples, anyValueSamples = 0, ordinarySamples = 0, nullSamples = 0, i31Samples = 0 } = row;
    // The tests classify disjoint carriers. Subtraction checks the total
    // without ever adding counts beyond the safe integer range.
    let remaining = row.samples;
    for (const count of [booleanSamples, ordinarySamples, nullSamples, i31Samples, anyValueSamples]) {
      if (!Number.isSafeInteger(count) || count < 0 || count > remaining)
        throw new Error("Invalid Prepared truthiness sample");
      remaining -= count;
    }
    if (row.samples < 16) continue;
    const minimumHits = row.samples - Math.floor(row.samples / 50);
    let path: TruthPath;
    let hits: number;
    if (booleanSamples >= minimumHits) {
      path = ["boolean"];
      hits = booleanSamples;
    } else if (anyValueSamples >= minimumHits) {
      path = ["anyValue"];
      hits = anyValueSamples;
    } else if (ordinarySamples + nullSamples >= minimumHits && ordinarySamples > row.samples / 2) {
      path = ["ordinary"];
      hits = ordinarySamples;
    } else if (ordinarySamples + anyValueSamples >= minimumHits) {
      path = anyValueSamples >= ordinarySamples ? ["anyValue", "ordinary"] : ["ordinary", "anyValue"];
      hits = anyValueSamples + ordinarySamples;
    } else if (i31Samples >= minimumHits) {
      path = ["i31"];
      hits = i31Samples;
    } else continue;

    const { unitId, value } = row;
    const key = JSON.stringify([unitId, value]);
    const old = rows.get(key);
    // Keep an eligible Boolean's established selection when several profile
    // rows describe the same site.
    if (old?.path[0] === "boolean" && path[0] !== "boolean") continue;
    if (!old || (path[0] === "boolean" && old.path[0] !== "boolean") || old.hits < hits)
      rows.set(key, { unitId, value, hits, path });
  }
  const ranked = [...rows.values()].sort(
    (a, b) => b.hits - a.hits || (a.unitId < b.unitId ? -1 : a.unitId === b.unitId ? a.value - b.value : 1),
  );
  configurations.set(types, { sources, ranked });
}

function wrapperName(site: TruthinessProfileSite): string {
  const key = JSON.stringify([site.sourceId, site.sourceSha256, site.unitId, site.value]);
  return (
    "__truth_pgo_" + Array.from(new TextEncoder().encode(key), (byte) => byte.toString(16).padStart(2, "0")).join("")
  );
}

function requestFor(types: PhysicalModuleStorage<unknown>["types"]) {
  const carrier = carriers.get(types);
  const options = configurations.get(types);
  return carrier && options && options.ranked?.length !== 0 ? { carrier, options } : undefined;
}

/** Whether {@link applyTruthinessProfile} has something to do for a module with these types. */
export const hasTruthinessProfile = (types: PhysicalModuleStorage<unknown>["types"]): boolean =>
  requestFor(types) !== undefined;

// The operand is already on the stack. Reload only its saved value on a
// successful payload check or when trying the next carrier.
function guard(types: Carriers, kind: FastCase | "null", get: NeutralInstr, miss: NeutralInstr[]): NeutralInstr[] {
  const type = kind === "null" ? undefined : types[kind];
  const hit: NeutralInstr[] = [];
  if (kind === "ordinary" || kind === "null" || (kind === "anyValue" && types.undefinedOnly))
    hit.push({ op: "i32.const", value: Number(kind === "ordinary") });
  else {
    hit.push(get, { op: "object.as", type: type! });
    if (kind === "anyValue") hit.push(...anyValueTruth(type!));
    else if (kind === "boolean") hit.push({ op: "record.get", type: type!, field: 0 });
    else hit.push({ op: "integer.unbox" }, { op: "i32.const", value: 0 }, { op: "i32.ne" });
  }
  return [
    kind === "null" ? { op: "object.is_null" } : { op: "object.is", type: type! },
    { op: "if", blockType: { kind: "val", type: { kind: "i32" } }, then: hit, else: miss },
  ];
}

/** The closed carrier consumed by both static and profile-guided truth tests. */
export function truthInput(signature?: TypeDef) {
  if (
    signature?.kind !== "func" ||
    signature.params.length !== 1 ||
    signature.results.length !== 1 ||
    signature.results[0]?.kind !== "i32"
  )
    return;
  const input = signature.params[0];
  return input?.kind === "eqref" || input?.kind === "anyref" ? input : undefined;
}

/** Map or specialize remaining physical calls to the authenticated native
 * ToBoolean helper. A request changes only these uses, never the SSA value. */
export function applyTruthinessProfile<M extends PhysicalModuleStorage<NeutralInstr>>(original: M, mod: M): M {
  const request = requestFor(original.types);
  if (!request) return mod;
  const { carrier, options } = request;
  const check = physicalFunctionIndex(mod, carrier.check);
  const matcher = directCallMatcher(mod);
  const signatures = indexPhysicalTypes(mod.types).entries;
  const toBoolean = mod.functions[check];
  const input = truthInput(toBoolean && signatures[toBoolean.typeIdx]?.definition);
  if (!input) return mod;
  const candidates = new Map<number, number>();
  const present = options.ranked && new Map<string, Set<number>>();
  for (const [index, fn] of mod.functions.entries()) {
    const type = signatures[fn.typeIdx]?.definition;
    const func = type?.kind === "sub" ? type.type : type;
    if (func?.kind !== "func") continue;
    walkInstructionDag(fn.body, (op) => {
      if (!matcher(op, check) || !op.truthProfile || !options.sources.has(op.truthProfile.unitId)) return;
      candidates.set(index, func.params.length);
      if (present) {
        const { unitId, value } = op.truthProfile;
        const values = present.get(unitId) ?? new Set<number>();
        values.add(value);
        present.set(unitId, values);
      }
    });
  }
  // Optimizing the Prepared program can remove or retarget truth calls.
  // Reserve the budget only for profiled operands that still reach ToBoolean.
  function structure(index?: number) {
    if (index === undefined) return;
    const def = signatures[index]?.definition;
    const type = def?.kind === "sub" ? def.type : def;
    return type?.kind === "struct" ? index : undefined;
  }
  const types: Carriers = {
    boolean: carrier.boxedBoolean,
    ordinary: structure(carrier.ordinaryObject),
    anyValue: structure(carrier.anyValue),
    undefinedOnly: carrier.undefinedOnly,
    i31: SMALL_INTEGER,
  };
  const selected = options.ranked && new Map<string, Map<number, TruthPath>>();
  if (selected) {
    const remaining = { boolean: 64, other: 16 };
    for (const { unitId, value, path } of options.ranked!) {
      if (!present!.get(unitId)?.has(value) || path.some((kind) => types[kind] === undefined)) continue;
      const budget = path[0] === "boolean" ? "boolean" : "other";
      if (!remaining[budget]) continue;
      remaining[budget]--;
      if (!selected.has(unitId)) selected.set(unitId, new Map());
      selected.get(unitId)!.set(value, path);
      if (!remaining.boolean && !remaining.other) break;
    }
    if (!selected.size) return mod;
  }
  const wrappers = new Map<string, number>();
  const functions = [...mod.functions];
  const emitMapWrapper = (site: TruthinessProfileSite): number => {
    const name = wrapperName(site);
    const previous = wrappers.get(name);
    if (previous !== undefined) return previous;
    // recordIfEdges visits the outer if first. Keep the optional
    // ordinary-object check fourth. Only append a fifth probe after all four.
    const get: NeutralInstr = { op: "local.get", index: 0 };
    const probes: (FastCase | "null")[] = ["i31", "null", "boolean"];
    if (types.ordinary !== undefined) {
      probes.unshift("ordinary");
      if (types.anyValue !== undefined) probes.unshift("anyValue");
    }
    let body: NeutralInstr[] = [get, { op: "call", funcIdx: carrier.check }];
    for (const kind of probes) body = [get, ...guard(types, kind, get, body)];
    const index =
      functions.push({
        name,
        typeIdx: toBoolean.typeIdx,
        exported: false,
        locals: [],
        body,
      }) - 1;
    wrappers.set(name, index);
    return index;
  };
  let changed = false;
  for (const [i, arity] of candidates) {
    const fn = mod.functions[i]!;
    const scratch = arity + fn.locals.length;
    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    let needsScratch = false;
    let rewritten = false;
    function rewrite(ops: NeutralInstr[]): NeutralInstr[] {
      const previous = memo.get(ops);
      if (previous) return previous;
      const next: NeutralInstr[] = [];
      memo.set(ops, next);
      for (const op of ops) {
        if (op.op === "call" && op.truthProfile && matcher(op, check)) {
          const { unitId, value } = op.truthProfile;
          const source = options.sources.get(unitId);
          const path = selected?.get(unitId)?.get(value);
          if (source && (!selected || path !== undefined)) {
            rewritten = true;
            if (path === undefined) {
              next.push({ ...op, funcIdx: emitMapWrapper({ ...source, unitId, value }) });
            } else {
              // No instruction between this test and either local.get can
              // change the local. Other stack operands are saved exactly once.
              const preceding = next.at(-1);
              const local = preceding?.op === "local.get" ? preceding.index : scratch;
              if (preceding?.op !== "local.get") {
                needsScratch = true;
                next.push({ op: "local.tee", index: scratch });
              }
              const get: NeutralInstr = { op: "local.get", index: local };
              const fallback = [get, op];
              const miss = path[1] ? [get, ...guard(types, path[1], get, fallback)] : fallback;
              next.push(...guard(types, path[0], get, miss));
            }
            continue;
          }
        }
        next.push(rewriteChildren(op, rewrite));
      }
      return next;
    }
    const body = rewrite(fn.body);
    if (!rewritten) continue;
    changed = true;
    functions[i] = {
      ...fn,
      body,
      locals: needsScratch ? [...fn.locals, { name: "truthProfileOperand", type: input }] : fn.locals,
    };
  }
  return changed ? { ...mod, functions } : mod;
}
