// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The profile of a finished module from training runs (#10701): which way its branches usually go, which arms never run
 * and which calls run often. `applyWasmBranchProfile` orders the code by it.
 */
import {
  countAnswers,
  countVisits,
  type Edge,
  type EdgeRow,
  type Initialization,
  recordEdges,
  type Workload,
} from "./branch-counts.js";
import {
  applyWasmBranchProfile,
  type Direction,
  inspectWasmCode,
  outlineProfiledArms,
  type WasmBranchProfile,
  withoutBranchHints,
} from "./branch-hints.js";
import {
  hottestOutlinedCalls,
  type HotCall,
  type HotPath,
  inlineHotCalls,
  type InlineProbe,
  isProfiledCall,
  MAX_HOT_BODY_BYTES,
  MAX_OUTLINED_BODY_BYTES,
} from "./hot-calls.js";
import { WasmEncoder } from "./encoder.js";
import { GC, OP, SECTION } from "./opcodes.js";
import { specializeTypedBranches, type TypedBranch, typedBranchSites } from "./typed-branches.js";
import { readSections } from "./wasm-sections.js";
import { Reader } from "../wasm/code-immediates.js";

/** Two or more runs on sample data: what only one of them shows is no rule. */
export interface TrainingRuns {
  readonly workloads: readonly Workload[];
  readonly start?: Initialization;
}
/** What the profile may do beyond the directions of the branches. */
export interface TrainingAims {
  /** Arms that never ran move out of their function. */
  readonly outlineCold?: boolean;
  /** Small functions are copied to the calls that run often. */
  readonly inlineHot?: boolean;
  /** Tests of a general type ask for the type that usually comes first. */
  readonly typedBranches?: boolean;
}

/** The runs that a decision rests on: each workload's second, without the initialization. */
const isWarm = (_: number, run: number): boolean => run % 2 === 1;
const FEWEST_VISITS = 32;

export function recordBranchProfile(
  training: Uint8Array,
  runs: TrainingRuns,
  { outlineCold = false, inlineHot = false, typedBranches: trainsTypes = false }: TrainingAims = {},
): WasmBranchProfile {
  if (runs.workloads.length < 2) throw new Error("expected two training cases");
  // An optimized module carries static hints. Training counts the directions itself.
  training = withoutBranchHints(training);
  const hotCalls = inlineHot ? trainCalls(training, runs) : undefined;
  const copies = hotCalls?.length ? trainPaths(training, hotCalls, runs) : undefined;
  if (copies) training = copies.binary;
  const typedBranches = trainsTypes ? trainTypes(training, runs) : undefined;
  if (typedBranches?.length) training = specializeTypedBranches(training, inspectWasmCode(training), typedBranches);
  const source = inspectWasmCode(training);
  const functions = samples(source, recordEdges(training, source, runs.workloads, runs.start), outlineCold);
  const split = inlineHot && outlineCold && outlineProfiledArms(training, source, functions);
  const outlinedCalls = split && trainCalls(split.binary, runs, true);
  return {
    schema: "wasmgc-branch-hints-v1",
    ...(outlinedCalls && outlinedCalls.length && { outlinedCalls }),
    functions: [...functions.values()],
    ...(hotCalls?.length && { hotCalls }),
    ...(copies?.hotPaths && { hotPaths: copies.hotPaths }),
    ...(typedBranches?.length && { typedBranches }),
  };
}

/** `binary` in the order that a run of it on sample data suggests. A module without a start section may have to be
 * initialized by its host. */
export function orderedByTraining(binary: Uint8Array, run: Workload, aims: TrainingAims) {
  const plain = withoutBranchHints(binary);
  const sections = new Set(readSections(plain, "the module").map(({ id }) => id));
  if (sections.has(SECTION.import)) throw new Error("the module has imports");
  const start: Initialization = sections.has(SECTION.start)
    ? "start"
    : ({ __module_init: initialize }) => typeof initialize === "function" && initialize();
  const checked: Workload = (exports) => {
    const answer: unknown = run(exports);
    if (answer instanceof Promise) throw new Error("it has to end before it returns, and answered a promise");
  };
  return applyWasmBranchProfile(plain, recordBranchProfile(plain, { workloads: [checked, checked], start }, aims));
}

type Code = ReturnType<typeof inspectWasmCode>;

/** What the profile says about each function, by its name and instructions. */
function samples({ functions }: Code, rows: readonly EdgeRow[], outlineCold: boolean) {
  const edgesOf = new Map(rows.map(({ j, edges }) => [j, edges]));
  const found = new Map<string, WasmBranchProfile["functions"][number]>();
  for (const { j, name, opcodes, body, offsets } of functions) {
    if (!name) continue;
    const key = JSON.stringify([name, opcodes]);
    const edges = edgesOf.get(j) ?? [];
    // Keep an ambiguous training identity as a veto, including for partial matches.
    const isAmbiguous = found.has(key);
    const directions = edges.map((edge) => (isAmbiguous ? null : direction(edge)));
    const isUsed = edges.some(({ then, otherwise }) => then.every((n, run) => n + otherwise[run]! >= FEWEST_VISITS));
    // Only move whole arms unseen in every run, including the initialization.
    const coldArms =
      outlineCold && !isAmbiguous && isUsed
        ? edges.map((edge, i) => (body[offsets[i]!] === OP.if ? unseenArms(edge) : 0))
        : undefined;
    found.set(key, { name, opcodes, directions, ...(coldArms && { coldArms }) });
  }
  return found;
}

const unseenArms = ({ then, otherwise }: Edge): number =>
  Number(then.every((n) => n === 0)) + 2 * Number(otherwise.every((n) => n === 0));

/** All runs must agree. Hints influence the layout only, even where the opposite arm was never seen. */
function direction({ then, otherwise }: Edge): Direction {
  const agrees = (hits: readonly number[]): boolean =>
    hits.every((n, run) => {
      const total = then[run]! + otherwise[run]!;
      return Number.isSafeInteger(total) && total >= FEWEST_VISITS && total - n <= Math.floor(total / 20);
    });
  return agrees(then) ? 1 : agrees(otherwise) ? 0 : null;
}

/** How often a call ran in the workload that needs it least, or 0 where that is too rare for a copy of `bytes`. */
function worthCopying({ then }: Edge, bytes: number, outlined = false): number {
  const hits = Math.min(...then.filter(isWarm));
  return hits >= (outlined ? 4096 : 40) && hits >= bytes * (outlined ? 2 : 0.65) ? hits : 0;
}

function trainCalls(training: Uint8Array, { workloads, start }: TrainingRuns, outlined = false): HotCall[] {
  const code = inspectWasmCode(training, false);
  for (const f of code.functions)
    f.offsets = f.refs
      .filter((ref) => ref.kind === "func" && isProfiledCall(f.body[ref.offset - 1], outlined))
      .map((ref) => ref.offset - 1);
  const sites: { edge: HotCall; hits: number }[] = [];
  const maxBytes = outlined ? MAX_OUTLINED_BODY_BYTES : MAX_HOT_BODY_BYTES;
  for (const { j, edges } of recordEdges(training, code, workloads, start, countVisits)) {
    const { body, offsets } = code.functions[j]!;
    const reader = new Reader(body);
    for (const [i, edge] of edges.entries()) {
      reader.pos = offsets[i]! + 1;
      const target = reader.u32();
      const size = code.functions[target]!.body.length;
      const hits = worthCopying(edge, size, outlined);
      if (j !== target && size <= maxBytes && hits) sites.push({ edge: [j, offsets[i]!, target], hits });
    }
  }
  return outlined ? hottestOutlinedCalls(code, sites) : sites.map(({ edge }) => edge);
}

/**
 * Measures each copied descendant at the entry of its own typed block. The route is recorded in the original binary,
 * since removing one copy shifts the later offsets in the expanded one.
 */
function trainPaths(training: Uint8Array, sites: HotCall[], { workloads, start }: TrainingRuns) {
  const code = inspectWasmCode(training);
  const collect = new Map<number, InlineProbe[]>();
  const trial = inlineHotCalls(training, code, sites, { collect });
  if (!collect.size) return { binary: trial, hotPaths: [] };
  const sample = inspectWasmCode(trial, false);
  for (const f of sample.functions) f.offsets = collect.get(f.j)?.map(({ offset }) => offset) ?? [];
  const hotPaths: HotPath[] = [];
  for (const { j, edges } of recordEdges(trial, sample, workloads, start, countVisits))
    for (const [k, edge] of edges.entries()) {
      const { path } = collect.get(j)![k]!;
      if (worthCopying(edge, code.functions[path.at(-1)!]!.body.length)) hotPaths.push(path);
    }
  return { binary: inlineHotCalls(training, code, sites, { hotPaths }), hotPaths };
}

const MOST_LEAVES_IN_FUNCTION = 8192;
const MOST_LEAVES = 200_000;

/** Reads the tested local once more above the original operand, which stays for the real test. */
function trainTypes(training: Uint8Array, { workloads, start }: TrainingRuns): TypedBranch[] {
  const code = inspectWasmCode(training, false);
  const candidates: { readonly hint: TypedBranch; readonly local: number }[] = [];
  for (const f of code.functions) f.offsets = [];
  for (const { j, off, base, leaves, local } of typedBranchSites(code)) {
    const { offsets } = code.functions[j]!;
    if (offsets.length + leaves.length > MOST_LEAVES_IN_FUNCTION || candidates.length + leaves.length > MOST_LEAVES)
      continue;
    for (const leaf of leaves) {
      offsets.push(off);
      candidates.push({ hint: [j, off, base, leaf], local });
    }
  }
  if (!candidates.length) return [];
  const rows = recordEdges(training, code, workloads, start, (i, memory) => {
    const { hint, local } = candidates[i]!;
    const out = new WasmEncoder();
    out.byte(OP.local_get);
    out.u32(local);
    out.bytes([GC.prefix, GC.ref_test]);
    out.i32(hint[3]);
    out.bytes(countAnswers(i, memory));
    out.byte(OP.drop);
    return out.finish();
  });
  const usually = ({ then, otherwise }: Edge): boolean =>
    then.every((n, run) => !isWarm(n, run) || (n >= 50 && n >= 0.98 * (n + otherwise[run]!)));
  return rows.flatMap(({ edges }) => edges).flatMap((edge, i) => (usually(edge) ? [candidates[i]!.hint] : []));
}
