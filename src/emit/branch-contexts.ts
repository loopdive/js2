// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { OP } from "./opcodes.js";

export type Direction = 0 | 1 | null;
type Code = { readonly opcodes: readonly number[] };
type Sample = Code & { readonly directions: readonly Direction[] };
type Bodies = ReadonlyMap<string, readonly Direction[] | null>;

const contextWindows = [12, 6, 3, 1] as const;
type Votes = [zero: number, one: number];

export interface WasmBranchContextProfile {
  readonly schema: "wasmgc-branch-context-v1";
  /** Two rows with the same opcodes are ambiguous. A recorder may already
   * have collapsed duplicate named bodies to one all-null row. Keep its veto. */
  readonly bodies?: Bodies;
  readonly votes: ReadonlyMap<string, Readonly<Votes>>;
}

function contextKey(opcodes: readonly number[], center: number, before: number) {
  const start = Math.max(0, center - before);
  return [before, center - start, ...opcodes.slice(start, center + 1 + Math.ceil(before / 2))].join(":");
}

export function centers({ opcodes }: Code) {
  const sites: number[] = [];
  for (const [i, op] of opcodes.entries()) if (op === OP.if || op === OP.br_if) sites.push(i);
  return sites;
}

export function verifyDirections(bits: readonly Direction[], length: number) {
  if (!Array.isArray(bits) || bits.length !== length) throw new Error("invalid Wasm branch profile");
  for (const bit of bits) {
    if (bit !== 0 && bit !== 1 && bit !== null) throw new Error("invalid Wasm branch profile");
  }
}

export function recordUnique<T>(map: Map<string, T | null>, key: string, value: T) {
  map.set(key, map.has(key) ? null : value);
}

export function trainContexts(samples: readonly Sample[], matchFunctions: boolean): WasmBranchContextProfile {
  const bodies = matchFunctions ? new Map<string, readonly Direction[] | null>() : undefined;
  const votes = new Map<string, Votes>();
  for (const { opcodes, directions } of samples) {
    if (bodies && directions.length) recordUnique(bodies, opcodes.join(","), directions.slice());
    for (const [i, center] of centers({ opcodes }).entries()) {
      const bit = directions[i]!;
      if (bit === null) continue;
      for (const before of contextWindows) {
        const id = contextKey(opcodes, center, before);
        let counts = votes.get(id);
        if (!counts) votes.set(id, (counts = [0, 0]));
        counts[bit]++;
      }
    }
  }
  return { schema: "wasmgc-branch-context-v1", votes, ...(bodies && { bodies }) };
}

type Target = Code & { readonly offsets: readonly number[] };

/** Ignore immediates, including call destinations. A match predicts a direction only. */
function matchedDirections<T extends Target>(functions: readonly T[], bodies: Bodies) {
  const targets = new Map<string, T | null>();
  for (const fn of functions) {
    if (!fn.offsets.length) continue;
    const key = fn.opcodes.join(",");
    if (bodies.get(key) != null) recordUnique(targets, key, fn);
  }
  const matches = new Map<T, readonly Direction[]>();
  for (const [key, fn] of targets) {
    if (!fn) continue;
    const bits = bodies.get(key)!;
    verifyDirections(bits, fn.offsets.length);
    matches.set(fn, bits);
  }
  return matches;
}

function voteCount(counts: Readonly<Votes>) {
  if (!Array.isArray(counts) || counts.length !== 2) throw new Error("invalid Wasm branch votes");
  const [zero, one] = counts;
  const total = zero + one;
  if (!Number.isSafeInteger(zero) || !Number.isSafeInteger(one) || !Number.isSafeInteger(total) || zero < 0 || one < 0)
    throw new Error("invalid Wasm branch votes");
  return total;
}

export function contextDirections<T extends Target>(functions: readonly T[], profile: WasmBranchContextProfile) {
  const matched = profile.bodies && matchedDirections(functions, profile.bodies);
  return (fn: T) => {
    // A matched null vetoes shorter predictions, just as on the named path.
    const exact = matched?.get(fn);
    if (exact) return exact;
    return centers(fn).map((center): Direction => {
      for (const before of contextWindows) {
        const counts = profile.votes.get(contextKey(fn.opcodes, center, before));
        if (counts === undefined) continue;
        const total = voteCount(counts);
        const [zero, one] = counts;
        if (total < 4) continue;
        if (Math.max(zero, one) < 0.9 * total) return null;
        return one > zero ? 1 : 0;
      }
      return null;
    });
  };
}
