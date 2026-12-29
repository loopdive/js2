// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { MemberAccessBuilders } from "./dynamic-member-access.js";
import { readProbe } from "./dynamic-read-probes.js";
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
export function repeatedElementReads(
  b: MemberAccessBuilders,
  isLoopIndex: (key: IrValueId) => boolean,
  lower: Lower,
): Lower {
  const expansions = new Map<IrInstr, () => IrInstr[]>();
  function match(body: readonly IrInstr[], at: number) {
    const first = indexedRead(body, at);
    if (!first || !isLoopIndex(first.read.key) || !b.kindsOf(first.read.recv).includes("object")) return;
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
    if (!next || first.read.recv !== next.read.recv || first.index.slotIndex !== next.index.slotIndex || forcesMiss())
      return;
    const { check, answer } = readProbe(b, "js.object.dense-element", first.read.recv, first.index.result!);
    for (const read of [first.read, next.read]) {
      expansions.set(read, () => [
        ...atPlaceOf(read, [
          ...(read === first.read ? check : []),
          answer((result) => lower({ ...read, result }), read.result!),
        ]),
      ]);
    }
  }
  return (instr) => {
    if (instr.kind === "for.loop") {
      for (let at = 2; at + 2 < instr.body.length; at++)
        if (instr.body[at]!.kind === "dyn.member_get") match(instr.body, at);
    }
    if (instr.kind === "dyn.member_get") return expansions.get(instr)?.() ?? lower(instr);
    return lower(instr);
  };
}
