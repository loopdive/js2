// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import { PREPARED_FOR_IN_OBJECT } from "../../shared/contracts/in-operator-helper.js";
import { calledIntrinsic } from "../core/node-questions.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { computedMemberAccess, type MemberAccessBuilders } from "./dynamic-member-access.js";
import { sharedMemberCall } from "./dynamic-shared-member-access.js";
import { denseProbe, readProbe } from "./dynamic-read-probes.js";
import { isRuntimeCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, booleanConst } from "./dynamic-value-types.js";
import { atPlaceOf } from "./expansion-places.js";

type Lower = (instr: IrInstr) => IrInstr[];

function indexedRead(body: readonly IrInstr[], at: number) {
  const index = body[at - 2],
    key = body[at - 1],
    read = body[at];
  if (
    index?.kind === "slot.read" &&
    key?.kind === "box" &&
    key.value === index.result &&
    read?.kind === "dyn.member_get" &&
    read.key === key.result &&
    read.result !== null
  )
    return { index, read };
}

/** (#10455) a[i] && f(a[i]). Only the truth test and a reload of the same
 * numeric local may separate the Gets. A getter or proxy misses the probe,
 * so the two ordinary reads can still have different results and effects. */
function repeatedElement(body: readonly IrInstr[], at: number, isLoopIndex: (key: IrValueId) => boolean) {
  const first = indexedRead(body, at);
  if (!first || !isLoopIndex(first.read.key)) return;
  const test = body[at + 1],
    branch = body[at + 2];
  if (
    test?.kind !== "dyn.truthy" ||
    test.value !== first.read.result ||
    (branch?.kind !== "if" && branch?.kind !== "if.stmt") ||
    branch.cond !== test.result
  )
    return;
  const next = indexedRead(branch.then, 2);
  if (!next || first.read.recv !== next.read.recv || first.index.slotIndex !== next.index.slotIndex) return;
  return { first: first.read, next: next.read, key: first.index.result! };
}

function firstRead(body: readonly IrInstr[], key: IrValueId) {
  // A lexical key can already be in SSA. A var binding is written only on presence.
  const [binding, reload, after] = body;
  const stored = binding?.kind === "slot.write";
  const read = stored ? after : binding;
  if (read?.kind !== "dyn.member_get" || read.result === null) return;
  if (stored) {
    if (
      binding.value !== key ||
      reload?.kind !== "slot.read" ||
      reload.slotIndex !== binding.slotIndex ||
      read.key !== reload.result
    )
      return;
  } else if (read.key !== key) return;
  return read;
}

type LoopRead = Extract<IrInstr, { kind: "call" | "dyn.member_get" }>;
export const isLoopRead = (instr: IrInstr): instr is LoopRead =>
  instr.kind === "dyn.member_get" || calledIntrinsic(instr) === "js.object.has";

/** The object used for Has may be the for-in wrapper of the receiver used for Get. */
export function readsListedReceiver(defs: MemberAccessBuilders["definitions"], object: IrValueId, receiver: IrValueId) {
  if (receiver === object) return true;
  const conversion = defs.get(object);
  return isRuntimeCall(conversion, PREPARED_FOR_IN_OBJECT) && conversion.args[0] === receiver;
}

/** (#10457) The for-in key belongs to a snapshot. Check the live receiver at
 * each visit. An own data hit proves presence and supplies the immediate Get.
 * A primitive's wrapper is only used for Has, so probe the unwrapped value. */
function listedRead(b: MemberAccessBuilders, has: Extract<LoopRead, { kind: "call" }>, key: IrInstr, branch: IrInstr) {
  if (
    calledIntrinsic(key) !== "js.object.key-list-get" ||
    key.result === null ||
    has.args[1] !== key.result ||
    branch.kind !== "if.stmt" ||
    branch.cond !== has.result
  )
    return;
  const read = firstRead(branch.then, key.result);
  if (!read) return;
  const object = has.args[0]!;
  if (!readsListedReceiver(b.definitions, object, read.recv)) return;
  return { first: has, next: read, key: key.result };
}

export function loopReadPairs(b: MemberAccessBuilders, isLoopIndex: (key: IrValueId) => boolean, lower: Lower): Lower {
  const expansions = new Map<IrInstr, () => IrInstr[]>();
  function match(step: LoopRead, body: readonly IrInstr[], at: number) {
    const pair =
      step.kind === "dyn.member_get"
        ? repeatedElement(body, at, isLoopIndex)
        : listedRead(b, step, body[at - 1]!, body[at + 1]!);
    if (!pair) return;
    const { first, next, key } = pair;
    const kinds = b.kindsOf(next.recv);
    if (!kinds.includes("object")) return;
    // A snapshot read on a polymorphic receiver can leave a full type
    // dispatch inside the loop, even when its key is known to be a string.
    const shared = first.kind === "call" && b.sharesComputedAccess && kinds.length > 1;
    const fallback = (read: LoopRead) => (result: IrValueId) => {
      if (read.kind === "dyn.member_get") {
        const { recv, key } = read;
        if (shared) return [sharedMemberCall(read, "get", [recv, key], result)];
        // Both keys reload a numeric slot. Repeat the full Get on a miss,
        // including the TypedArray path, without probing dense storage again.
        if (first.kind === "dyn.member_get")
          return computedMemberAccess(b, { instr: read, recv, key, mode: { kind: "read", denseMiss: true } }, result);
      }
      return lower({ ...read, result });
    };
    if ((first.kind === "call" && !b.objects.localRecords) || forcesMiss()) {
      // Keep the same fallback even when there is no local probe.
      if (shared) expansions.set(next, () => fallback(next)(next.result!));
      return;
    }
    const { check, answer, miss } =
      first.kind === "dyn.member_get"
        ? denseProbe(b, next, next.recv, key)
        : readProbe(b, "js.object.try-read-own-data", next.recv, key);
    for (const read of [first, next]) {
      expansions.set(read, () => {
        const guarded =
          read.kind === "call"
            ? b.branch(miss, fallback(read), (r) => [booleanConst(true, r)], read.result!, BOOLEAN)
            : answer(fallback(read), read.result!);
        return [...atPlaceOf(read, read === first ? [...check, guarded] : [guarded])];
      });
    }
  }
  return (instr) => {
    if (instr.kind === "for.loop") {
      for (let at = 1; at + 1 < instr.body.length; at++) {
        const step = instr.body[at]!;
        if (isLoopRead(step)) match(step, instr.body, at);
      }
    }
    return expansions.get(instr)?.() ?? lower(instr);
  };
}
