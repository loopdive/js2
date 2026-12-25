// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Where the values of a function's locals come from, for the passes that predict what a site meets. A prediction only:
 * an assignment need not dominate a use, so no guard may be dropped for an answer of this module.
 */
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { inspectReceiverSites } from "./receiver-helper-sites.js";

/** An instruction by its list and its place in it. */
export type Site = readonly [NeutralInstr[], number];

// A class reaches its binding through the copies that its definition makes. A cycle of copies has no origin.
const MAX_COPIES = 8;

export const resolve = (site: Site | null | undefined): NeutralInstr | undefined => site?.[0][site[1]];

export type LocalOrigins = ReturnType<typeof localOrigins>;

/** Visits each instruction of `fn` once, then answers what its locals hold. */
export function localOrigins(
  fn: WasmFunction<NeutralInstr>,
  visit: (ops: NeutralInstr[], i: number, op: NeutralInstr) => void,
) {
  const definitions = new Map<number, Site | null>();
  inspectReceiverSites(fn, (ops, i, op) => {
    if (op.op === "local.set" || op.op === "local.tee")
      definitions.set(op.index, definitions.has(op.index) ? null : [ops, i - 1]);
    visit(ops, i, op);
  });
  /** Where the only assignment of the local `op` reads gets its value: `null` for several, `undefined` for none. */
  const definition = (op: NeutralInstr | undefined) => (op?.op === "local.get" ? definitions.get(op.index) : undefined);
  /**
   * Where the value which `ops[at]` leaves is computed, behind copies from local to local; a read of a parameter stands
   * for its value.
   */
  const originSite = (ops: NeutralInstr[], at: number | undefined): Site | undefined => {
    let site: Site | null | undefined = at === undefined ? undefined : [ops, at];
    for (let copies = 0; site && copies < MAX_COPIES; copies++) {
      const op = resolve(site);
      if (op?.op === "local.tee") site = [site[0], site[1] - 1];
      else if (op?.op === "local.get" && definition(op) !== undefined) site = definition(op);
      else return site;
    }
    return undefined;
  };
  const origin = (ops: NeutralInstr[], at: number | undefined) => resolve(originSite(ops, at));
  return { definition, origin, originSite };
}
