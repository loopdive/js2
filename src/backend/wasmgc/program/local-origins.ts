// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Where the values of a function's locals come from, for the passes that predict what a site meets. A prediction only:
 * an assignment need not dominate a use, so no guard may be dropped for an answer of this module.
 */
import { walkChildren } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

/** An instruction by its list and its place in it. */
export type Site = readonly [NeutralInstr[], number];

// A class reaches its binding through the copies that its definition makes. A cycle of copies has no origin.
const MAX_COPIES = 8;

export const resolve = (site: Site | null | undefined): NeutralInstr | undefined => site?.[0][site[1]];

/** Visits each instruction of `body` once, then answers what its locals hold. */
export function localOrigins(body: NeutralInstr[], visit: (op: NeutralInstr, ops: NeutralInstr[], i: number) => void) {
  const definitions = new Map<number, Site | null>();
  const seen = new WeakSet<NeutralInstr[]>();
  function scan(ops: NeutralInstr[]): void {
    if (seen.has(ops)) return;
    seen.add(ops);
    for (const [i, op] of ops.entries()) {
      if (op.op === "local.set" || op.op === "local.tee")
        definitions.set(op.index, definitions.has(op.index) ? null : [ops, i - 1]);
      visit(op, ops, i);
      walkChildren(op, scan);
    }
  }
  scan(body);
  /** Where the only assignment of the local `op` reads gets its value. */
  const definition = (op: NeutralInstr | undefined) => (op?.op === "local.get" ? definitions.get(op.index) : undefined);
  /** The instruction that computes the value which `ops[at]` leaves, behind copies from local to local. */
  const origin = (ops: NeutralInstr[], at: number | undefined): NeutralInstr | undefined => {
    let site: Site | null | undefined = at === undefined ? undefined : [ops, at];
    for (let copies = 0; site && copies < MAX_COPIES; copies++) {
      const op = resolve(site);
      if (op?.op === "local.tee") site = [site[0], site[1] - 1];
      else if (op?.op === "local.get") site = definition(op);
      else return op;
    }
    return undefined;
  };
  return { definition, origin };
}
