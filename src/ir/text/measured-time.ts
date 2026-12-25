// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9476) Puts the time that a CPU profile measured beside the functions of a performance report. An estimate from the
// source alone does not find where a large program spends its time.

import { type PerformanceReport, roundedShare } from "./performance-report.js";

/** What is read of a V8 CPU profile (`node --cpu-prof`). */
export interface CpuProfile {
  readonly nodes: readonly {
    readonly id: number;
    /** `columnNumber` is where the code of a WebAssembly function begins in its file. */
    readonly callFrame: { readonly functionName: string; readonly url: string; readonly columnNumber: number };
    readonly hitCount?: number;
    readonly children?: readonly number[];
  }[];
}

type Row = PerformanceReport["functions"][number];
/** Several functions have this name, and a profile does not tell which of them a copy was made from. */
const AMBIGUOUS = Symbol("ambiguous");
type Owner = Row | typeof AMBIGUOUS;
type Frame = CpuProfile["nodes"][number]["callFrame"];

/**
 * Finds the function that a frame belongs to: by where its code begins, checked by its name, so a profile of another
 * module finds nothing. A copy that the backend specialized is only known by the name of its original and a suffix.
 */
function ownerFinder(rows: readonly Row[], { nodes }: CpuProfile): ((frame: Frame) => Owner | undefined) | undefined {
  const byCode = new Map<string, Row>();
  const byName = new Map<string, Owner>();
  for (const row of rows) {
    for (const { name, offset } of row.wasmFunctions) {
      byCode.set(`${offset} ${name}`, row);
      byName.set(name, byName.has(name) && byName.get(name) !== row ? AMBIGUOUS : row);
    }
  }
  const exact = ({ functionName, columnNumber }: Frame) => byCode.get(`${columnNumber} ${functionName}`);
  if (!nodes.some(({ callFrame }) => exact(callFrame))) return undefined;
  return (frame) => {
    const { functionName } = frame;
    const found = exact(frame);
    if (found) return found;
    for (let end = functionName.lastIndexOf("__"); end > 0; end = functionName.lastIndexOf("__", end - 1)) {
      const original = byName.get(functionName.slice(0, end));
      if (original) return original;
    }
    return undefined;
  };
}

/** `report` with the measured time of each function and in its order; undefined where the profile knows none of them. */
export function withMeasuredTime(report: PerformanceReport, profile: CpuProfile): PerformanceReport | undefined {
  const ownerOf = ownerFinder(report.functions, profile);
  if (!ownerOf) return undefined;
  const { nodes } = profile;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const samples = new Map<Row, number>();
  // A helper of the compiler counts for the function that called it.
  const pending = nodes
    .filter(({ callFrame }) => callFrame.functionName === "(root)")
    .map((node) => ({ node, caller: undefined as Owner | undefined }));
  for (let next = pending.pop(); next; next = pending.pop()) {
    const { node, caller } = next;
    const isWasm = node.callFrame.url.startsWith("wasm://");
    const owner = isWasm ? (ownerOf(node.callFrame) ?? caller) : undefined;
    if (owner && owner !== AMBIGUOUS) samples.set(owner, (samples.get(owner) ?? 0) + (node.hitCount ?? 0));
    for (const id of node.children ?? []) pending.push({ node: byId.get(id)!, caller: owner });
  }
  const all = [...samples.values()].reduce((sum, count) => sum + count, 0);
  if (all === 0) return undefined;
  const timed = report.functions.map((row) => ({ ...row, time: roundedShare(samples.get(row) ?? 0, all) }));
  return { ...report, functions: timed.sort((a, b) => b.time - a.time || b.cost - a.cost) };
}
