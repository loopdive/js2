// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  i32Const as n,
  i32If,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
  nullableRef,
  objectAs,
  objectIs,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { asciiTokenRegionOperand } from "../../../shared/contracts/ascii-token-region.js";
import { rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { reserveOwnDataRow, type RowRetirement } from "../startup/own-data-rows.js";
import { projectionRewriter } from "./closed-projection.js";
import { descriptorUse, ordinaryOwnerBefore } from "./own-layout-read.js";
import { rowsOf, seek, siteAt } from "../../../wasm/physical/code-columns.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

const cursorAccesses = seek(["local.get", "local.set", "local.tee"]);

interface Site {
  ops: NeutralInstr[];
  at: number;
  owner: number;
  key: number;
  use: NonNullable<ReturnType<typeof descriptorUse>>;
}

/** The ordinary operand immediately before the first lookup. Test the
 * narrower row first so the hot arm needs only one cast. Both arms still
 * publish the original owner and reject every nonzero object flag. */
function ordinaryRow(first: Site, base: number, type: number, local: number, retired: NeutralInstr) {
  const { ops, at, owner } = first;
  const prefix = ordinaryOwnerBefore(ops, at, base, owner);
  if (!prefix) return;
  const { raw, test, inverse, miss, load, cast, save, flags, reject } = prefix;
  const ordinary = { ...reject, depth: reject.depth + 1 };
  return [
    raw,
    objectIs(type),
    i32If(
      [load, objectAs(type), tee(local), save, flags, ordinary, get(local), retired],
      [load, test, inverse, { ...miss, depth: miss.depth + 1 }, load, cast, save, flags, ordinary, n(1)],
    ),
  ];
}

/** Only specialize the two ordinary context probes in a registered scanner.
 * Both keys come from the closed caller proof. The first probe captures the
 * typed object. Its identity survives calls, whereas its descriptors may be
 * retired and its payloads may change independently at either access. */
export function specializeCursorContext(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: Pick<NativeReceiverSlots, "object" | "propEntry" | "findOwn">,
  dispatch: number,
  keys: ReadonlyMap<number, number>,
  retirement: RowRetirement,
  stableDescriptors = false,
) {
  const fn = mod.functions[dispatch]!;
  const sig = indexPhysicalTypes(mod.types).entries[fn.typeIdx]?.definition;
  const [root, failure] = fn.body;
  // The initializer must run at most once. A second use of the same
  // instruction array as a loop body could otherwise reuse a stale local.
  if (
    sig?.kind !== "func" ||
    fn.body.length !== 2 ||
    failure?.op !== "i32.const" ||
    failure.value !== -1 ||
    root?.op !== "block" ||
    root.blockType.kind !== "empty"
  )
    return;
  const match = directCallMatcher(mod);
  const fields = [asciiTokenRegionOperand("override"), asciiTokenRegionOperand("preserve")];
  const sites = new Map<number, Site>();
  const writes = new Map<number, number>();
  let ambiguous = false;
  for (const row of rowsOf(fn.body, cursorAccesses)) {
    const { ops, i: at, op: base } = siteAt(row);
    if (base.op === "local.tee" || base.op === "local.set") writes.set(base.index, (writes.get(base.index) ?? 0) + 1);
    const arg = ops[at + 2];
    if (
      base.op !== "local.get" ||
      ops[at + 1]?.op !== "object.non_null" ||
      arg?.op !== "local.get" ||
      !match(ops[at + 3], slots.findOwn)
    )
      continue;
    const field = fields.indexOf(arg.index);
    const key = keys.get(arg.index);
    if (field < 0 || key === undefined) continue;
    const use = descriptorUse(ops, at + 4, slots.propEntry);
    if (
      !use ||
      sites.has(field) ||
      use.check[1]?.op !== "i32.const" ||
      use.check[1].value !== (flags.accessor | flags.tombstone) ||
      use.check[3]?.op !== "i32.const" ||
      use.check[3].value !== 0
    )
      ambiguous = true;
    else sites.set(field, { ops, at, owner: base.index, key, use });
  }
  const first = sites.get(0),
    last = sites.get(1);
  if (
    ambiguous ||
    !first ||
    !last ||
    first.ops !== root.body ||
    first.owner !== last.owner ||
    writes.get(first.owner) !== 1 ||
    !root.body
      .slice(0, first.at)
      .some((op) => (op.op === "local.set" || op.op === "local.tee") && op.index === first.owner)
  )
    return;
  const row = reserveOwnDataRow(mod, slots.object, slots.propEntry, [first.key, last.key], retirement, true);
  if (!row || row.retired === undefined) return;
  const local = sig.params.length + fn.locals.length;
  const retired = recordGet(row.type, row.retired);
  const ordinary = ordinaryRow(first, slots.object, row.type, local, retired);
  const rewrite = projectionRewriter(cursorAccesses, (ops, child) => {
    const out: NeutralInstr[] = [];
    for (let i = 0; i < ops.length; i++) {
      const site: Site | undefined =
        ops === first.ops && i === first.at ? first : ops === last.ops && i === last.at ? last : undefined;
      if (!site) {
        out.push(rewriteChildren(ops[i]!, child));
        continue;
      }
      // A null local (also on an edge bypassing the first check) or a
      // retired row uses the original own lookup at the original point.
      if (site === first) {
        if (ordinary) out.splice(-9, 9, ...ordinary);
        else
          out.push(
            get(first.owner),
            objectIs(row.type),
            i32If([get(first.owner), objectAs(row.type), tee(local), retired], [n(1)]),
          );
      } else {
        out.push(get(local), { op: "object.is_null" });
        if (!stableDescriptors) out.push(i32If([n(1)], [get(local), retired]));
      }
      // The first tee precedes retirement validation. Clear even an
      // already-retired row on this miss before using null as the only
      // validity check at the second site. Always reload the payload.
      const slow = [...ops.slice(i, i + 4), ...site.use.slow];
      if (stableDescriptors && site === first) slow.unshift({ op: "object.null", type: row.type }, set(local));
      out.push(ifEmpty(slow, [get(local), recordGet(row.type, row.offset + Number(site === last)), site.use.save]));
      i += 14;
    }
    return out;
  });
  mod.functions[dispatch] = {
    ...fn,
    locals: [...fn.locals, { name: "cursorContext", type: nullableRef(row.type) }],
    body: rewrite(fn.body),
  };
}
