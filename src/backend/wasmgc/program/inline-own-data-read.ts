// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  hotOwnDataSites,
  type PropertyReadTrainingRequest,
  checkTrainingExports,
  counterExport,
  siteCountPrefix,
} from "./property-read-profile.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import type { Instr, LocalDef } from "../../../wasm/model/instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";

type Block = Extract<Instr, { op: "block" }>;
type RewriteChildren = (op: Instr, rewrite: (body: Instr[]) => Instr[]) => Instr;

// A miss reruns the ordinary reader. Only duplicate reads and private scratch writes.
const pureProbeOps = new Set([
  "global.get",
  "i32.const",
  "i32.ne",
  "i32.eqz",
  "i32.and",
  "i32.sub",
  "ref.test",
  "ref.cast",
  "ref.as_non_null",
  "ref.is_null",
  "ref.eq",
  "struct.get",
  "array.get",
  "array.len",
]);
const isLocal = (op: Instr) => op.op === "local.get" || op.op === "local.set" || op.op === "local.tee";

/** Borrow the authenticated reader through its first successful own-data return. */
function ownDataProbe(fast: Block, getter: WasmFunction) {
  const pos = fast.body.findIndex((op) => op.op === "block");
  const hit = fast.body[pos];
  if (hit?.op !== "block" || hit.blockType.kind !== "empty" || hit.body.at(-1)?.op !== "return") return;
  const prefix = fast.body.slice(0, pos);
  const successfulRead = hit.body.slice(0, -1);
  const scratches = new Map<number, LocalDef>();
  for (const op of [...prefix, ...successfulRead]) {
    if (isLocal(op)) {
      if (op.op === "local.get" && (op.index === 0 || op.index === 1)) continue;
      const slot = getter.locals[op.index - 3];
      if (!slot) return;
      scratches.set(op.index, slot);
    } else if (!(op.op === "br_if" && op.depth === 0) && !pureProbeOps.has(op.op)) return;
  }
  return { prefix, successfulRead, scratches };
}

type Probe = NonNullable<ReturnType<typeof ownDataProbe>>;

function inlineOwnDataReads(
  fn: WasmFunction,
  parameterCount: number,
  helper: number,
  probe: Probe,
  rewriteChildren: RewriteChildren,
  nextSite: () => number,
  selected: Set<number> | undefined,
  counter: (slot: number) => Instr[],
): WasmFunction {
  const locals: LocalDef[] = [];
  const scratchLocal = new Map<number, number>();
  const cache = new WeakMap<Instr[], Instr[]>();
  const rewrite = (ops: Instr[]): Instr[] => {
    const cached = cache.get(ops);
    if (cached) return cached;
    const out: Instr[] = [];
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
      if (!locals.length) {
        for (const [index, slot] of probe.scratches) {
          scratchLocal.set(index, parameterCount + fn.locals.length + locals.length);
          locals.push({ ...slot, name: "ownData_" + slot.name });
        }
      }
      const remap = (op: Instr): Instr => {
        if (!isLocal(op)) return op;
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
  return locals.length ? { ...fn, locals: [...fn.locals, ...locals], body } : fn;
}

/** One indexed counter array belongs to each training instance. Optimized instances have no counters. */
export function profileOwnDataReads<M extends PhysicalModuleStorage>(
  fused: M,
  fast: Block,
  getter: WasmFunction,
  helper: number,
  owners: ReadonlySet<number>,
  training: PropertyReadTrainingRequest<M>,
  rewriteChildren: RewriteChildren,
): M {
  const digest = training.fingerprint(fused);
  const request = training.request;
  const selected = request.mode === "use" ? hotOwnDataSites(request.profile, digest) : undefined;
  const entries = indexPhysicalTypes(fused.types).entries;
  const counterArray = entries.length;
  const counterGlobal = fused.globals.length;
  const n = (value: number): Instr => ({ op: "i32.const", value });
  const address = (): Instr => ({ op: "global.get", index: counterGlobal });
  const tick = (slot: number): Instr[] =>
    selected
      ? []
      : [
          address(),
          n(slot),
          address(),
          n(slot),
          { op: "array.get", typeIdx: counterArray },
          { op: "f64.const", value: 1 },
          { op: "f64.add" },
          { op: "array.set", typeIdx: counterArray },
        ];
  let count = 0;
  const nextSite = () => count++;
  const probe = ownDataProbe(fast, getter);
  const functions = fused.functions.map((fn, index) => {
    const type = entries[fn.typeIdx]?.definition;
    return owners.has(index) && probe && type?.kind === "func"
      ? inlineOwnDataReads(fn, type.params.length, helper, probe, rewriteChildren, nextSite, selected, tick)
      : fn;
  });
  if (request.mode === "use") {
    if (request.profile.sites.length !== count) throw new Error("WasmGC property-read site count mismatch");
    return { ...fused, functions };
  }
  checkTrainingExports(fused);
  const reader = functions.length;
  functions.push({
    name: counterExport,
    typeIdx: counterArray + 1,
    locals: [],
    body: [address(), { op: "local.get", index: 0 }, { op: "array.get", typeIdx: counterArray }],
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
        init: [n(2 * count), { op: "array.new_default", typeIdx: counterArray }],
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
