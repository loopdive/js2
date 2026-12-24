// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  hotOwnDataSites,
  type PropertyReadTrainingRequest,
  counterExport,
  siteCountPrefix,
} from "./property-read-profile.js";
import { isLocalAccess } from "../../../wasm/model/instruction-walk.js";
import { shareLocals } from "../../../wasm/physical/shared-locals.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";

type Block = Extract<NeutralInstr, { op: "block" }>;
type RewriteChildren = (op: NeutralInstr, rewrite: (body: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr;

// A miss reruns the ordinary reader. Only duplicate reads and private scratch writes.
const pureProbeOps = new Set([
  "global.get",
  "i32.const",
  "i32.ne",
  "i32.eqz",
  "i32.and",
  "i32.sub",
  "object.is",
  "object.as",
  "object.non_null",
  "object.is_null",
  "object.same",
  "record.get",
  "sequence.get",
  "sequence.length",
]);

/** Borrow the authenticated reader through its first successful own-data return. */
function ownDataProbe(fast: Block, getter: WasmFunction<NeutralInstr>) {
  // The copied br_if exits move into an empty block, so the original target must be one too.
  if (fast.blockType.kind !== "empty") return;
  const pos = fast.body.findIndex((op) => op.op === "block");
  const hit = fast.body[pos];
  if (hit?.op !== "block" || hit.blockType.kind !== "empty" || hit.body.at(-1)?.op !== "return") return;
  const prefix = fast.body.slice(0, pos);
  const successfulRead = hit.body.slice(0, -1);
  const scratches = new Map<number, LocalDef>();
  for (const op of [...prefix, ...successfulRead]) {
    if (isLocalAccess(op)) {
      if (op.op === "local.get" && (op.index === 0 || op.index === 1)) continue;
      const slot = getter.locals[op.index - 3];
      if (!slot) return;
      scratches.set(op.index, slot);
    } else if (!(op.op === "br_if" && op.depth === 0) && !pureProbeOps.has(op.op)) return;
  }
  return { prefix, successfulRead, scratches };
}

/** Reuse only the live data hit. Both miss exits now lead to the same slow
 * continuation. An accessor must still receive the original receiver. */
export function normalizedOwnRead(fast: Block, getter: WasmFunction<NeutralInstr>): NeutralInstr[] {
  const probe = ownDataProbe(fast, getter);
  if (!probe) return [];
  return [
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [...probe.prefix, ...probe.successfulRead, { op: "return" }],
    },
  ];
}

type Probe = NonNullable<ReturnType<typeof ownDataProbe>>;

function inlineOwnDataReads(
  fn: WasmFunction<NeutralInstr>,
  parameterCount: number,
  helper: number,
  probe: Probe,
  rewriteChildren: RewriteChildren,
  nextSite: () => number,
  selected: Set<number> | undefined,
  counter: (slot: number) => NeutralInstr[],
): WasmFunction<NeutralInstr> {
  const locals: LocalDef[] = [];
  const scratchLocal = new Map<number, number>();
  let inlined = false;
  const cache = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  const rewrite = (ops: NeutralInstr[]): NeutralInstr[] => {
    const cached = cache.get(ops);
    if (cached) return cached;
    const out: NeutralInstr[] = [];
    cache.set(ops, out);
    for (let i = 0; i < ops.length; i++) {
      const receiver = ops[i]!,
        key = ops[i + 1],
        diag = ops[i + 2],
        call = ops[i + 3];
      if (
        receiver.op !== "local.get" ||
        key?.op !== "global.get" ||
        diag?.op !== "i32.const" ||
        call?.op !== "call" ||
        call.funcIdx !== helper
      ) {
        out.push(rewriteChildren(receiver, rewrite));
        continue;
      }
      const site = nextSite();
      if (selected && !selected.has(site)) {
        out.push(receiver, key, diag, call);
        i += 3;
        continue;
      }
      if (!inlined) {
        inlined = true;
        for (const [index, slot] of probe.scratches) {
          scratchLocal.set(index, parameterCount + fn.locals.length + locals.length);
          locals.push({ ...slot, name: "ownData_" + slot.name });
        }
      }
      const remap = (op: NeutralInstr): NeutralInstr => {
        if (!isLocalAccess(op)) return op;
        if (op.index === 0) return receiver;
        if (op.index === 1) return key;
        return { ...op, index: scratchLocal.get(op.index)! };
      };
      // The success branch bypasses normalization and the complete read. Both miss paths
      // reach that original call with the original receiver, key and diagnostics.
      out.push(...counter(2 * site), {
        op: "block",
        blockType: { kind: "val", type: { kind: "anyref" } },
        body: [
          {
            op: "block",
            blockType: { kind: "empty" },
            body: [
              ...probe.prefix.map(remap),
              {
                op: "block",
                blockType: { kind: "empty" },
                body: [...probe.successfulRead.map(remap), ...counter(2 * site + 1), { op: "br", depth: 2 }],
              },
            ],
          },
          receiver,
          key,
          diag,
          call,
        ],
      });
      i += 3;
    }
    return out;
  };
  const body = rewrite(fn.body);
  return inlined ? { ...fn, locals: [...fn.locals, ...locals], body } : fn;
}

/** The fused reader's call sites and the fast path whose own-data probe they may copy. */
export interface OwnDataReadSites {
  readonly fast: Block;
  readonly getter: WasmFunction<NeutralInstr>;
  readonly helper: number;
  readonly owners: ReadonlySet<number>;
  readonly rewriteChildren: RewriteChildren;
}

/**
 * (#8757) The end of every way through the finalization. Locals share slots only here, because a step before may ask
 * whether a local is written once (`passReceiverArguments`). The profile's fingerprint is taken of the shared form.
 */
export function shareLocalsAndProfile<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  training: PropertyReadTrainingRequest<M> | undefined,
  reads?: OwnDataReadSites,
): M {
  const shared = shareLocals(mod);
  return training ? profileOwnDataReads(shared, training, reads) : shared;
}

/**
 * Train or apply a profile. One indexed counter array belongs to each training instance;
 * optimized instances have no counters. A module without fused reads has no sites.
 */
function profileOwnDataReads<M extends PhysicalModuleStorage<NeutralInstr>>(
  fused: M,
  training: PropertyReadTrainingRequest<M>,
  reads?: OwnDataReadSites,
): M {
  const digest = training.fingerprint(fused);
  const request = training.request;
  const selected = request.mode === "use" ? hotOwnDataSites(request.profile, digest) : undefined;
  const entries = indexPhysicalTypes(fused.types).entries;
  const counterArray = entries.length;
  const counterGlobal = fused.globals.length + fused.imports.filter((i) => i.desc.kind === "global").length;
  const n = (value: number): PlainInstr => ({ op: "i32.const", value });
  const address = (): PlainInstr => ({ op: "global.get", index: counterGlobal });
  const tick = (slot: number): NeutralInstr[] =>
    selected
      ? []
      : [
          address(),
          n(slot),
          address(),
          n(slot),
          { op: "sequence.get", type: counterArray },
          { op: "f64.const", value: 1 },
          { op: "f64.add" },
          { op: "sequence.set", type: counterArray },
        ];
  let count = 0;
  const nextSite = () => count++;
  const probe = reads && ownDataProbe(reads.fast, reads.getter);
  const functions = fused.functions.map((fn, index) => {
    const type = entries[fn.typeIdx]?.definition;
    return reads && probe && reads.owners.has(index) && type?.kind === "func"
      ? inlineOwnDataReads(fn, type.params.length, reads.helper, probe, reads.rewriteChildren, nextSite, selected, tick)
      : fn;
  });
  if (request.mode === "use") {
    if (request.profile.sites.length !== count) throw new Error("Property-read site count mismatch");
    return { ...fused, functions };
  }
  if (fused.exports.some((e) => e.name === counterExport || e.name.startsWith(siteCountPrefix)))
    throw new Error("Property-read training export collision");
  const reader = functions.length;
  functions.push({
    name: counterExport,
    typeIdx: counterArray + 1,
    locals: [],
    body: [address(), { op: "local.get", index: 0 }, { op: "sequence.get", type: counterArray }],
    exported: true,
  });
  return {
    ...fused,
    functions,
    types: [
      ...fused.types,
      { kind: "array", name: "PropertyReadCounts", element: { kind: "f64" }, mutable: true },
      { kind: "func", params: [{ kind: "i32" }], results: [{ kind: "f64" }] },
    ],
    globals: [
      ...fused.globals,
      {
        name: "propertyReadCounts",
        type: { kind: "ref", typeIdx: counterArray },
        mutable: false,
        init: [n(2 * count), { op: "sequence.new_default", type: counterArray }],
      },
      { name: "propertyReadSiteCount", type: { kind: "i32" }, mutable: false, init: [n(count)] },
    ],
    exports: [
      ...fused.exports,
      { name: counterExport, desc: { kind: "func", index: reader } },
      { name: siteCountPrefix + digest, desc: { kind: "global", index: counterGlobal + 1 } },
    ],
  };
}
