// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { WasmEncoder } from "./encoder.js";
import { isUncalledBody } from "./inlining-budget.js";
import {
  Reader,
  closesBlock,
  codeImmediates,
  isDecodedSimdOpcode,
  opensBlock,
  type CodeImmediate,
} from "../wasm/code-immediates.js";
import { inlineHotCalls, type HotCall } from "./hot-calls.js";
import { specializeTypedBranches, type TypedBranch } from "./typed-branches.js";
import { outlineColdArms } from "./cold-arms.js";
import { customName } from "./cold-arm-types.js";
import { OP } from "./opcodes.js";
import { referenceBranchDirection, staticBranchDirections } from "./static-branch-hints.js";
import {
  BRANCH_HINT_SECTION,
  type BranchHint,
  readBranchHints,
  writeBranchHintSection,
} from "./branch-hint-section.js";

export type Direction = 0 | 1 | null;
type Body = { readonly name: string; readonly opcodes: readonly number[] };
type Sample = Body & {
  readonly directions: readonly Direction[];
  /** Optional, aligned with directions. Bit 1 moves the then arm, bit 2
   * the else arm. Only an unambiguous exact opcode match can split code. */
  readonly coldArms?: readonly number[];
};
/** One direction per if or br_if in instruction order. null forbids prediction.
 * Prefixed opcodes are stored as 256 * (1 + subopcode) + prefix. */
export interface WasmBranchProfile {
  readonly schema: "wasmgc-branch-hints-v1";
  readonly functions: readonly Sample[];
  readonly hotCalls?: readonly HotCall[];
  /** Call offsets after cold arms have moved to helpers. */
  readonly outlinedCalls?: readonly HotCall[];
  readonly typedBranches?: readonly TypedBranch[];
}

function sections(bytes: Uint8Array) {
  const r = new Reader(bytes),
    parts = [];
  while (r.pos < bytes.length) parts.push({ offset: r.pos, id: r.byte(), payload: r.blob() });
  return parts;
}

/** Decode the final standalone binary without instantiating the application.
 * Body offsets start at the locals vector, after the encoded body length. */
export function inspectWasmCode(bytes: Uint8Array, branches = true) {
  const names = functionNames(standaloneModule(bytes, branches));
  const code = decodeCode(bytes, branches, names);
  // Rewriters need every physical slot, including the unnamed trailing
  // functions added for the inlining budget. Only profile samples omit them.
  if (code.functions.some((f) => !f.name && !isUncalledBody(f.body))) throw new Error("missing function name");
  return code;
}

function standaloneModule(bytes: Uint8Array, branches: boolean) {
  const mod = new WebAssembly.Module(Uint8Array.from(bytes));
  if (WebAssembly.Module.imports(mod).length) throw new Error("expected standalone module");
  if (branches && WebAssembly.Module.customSections(mod, BRANCH_HINT_SECTION).length)
    throw new Error("branch hints already present");
  return mod;
}

function functionNames(mod: WebAssembly.Module) {
  const ns = WebAssembly.Module.customSections(mod, "name");
  if (ns.length !== 1) throw new Error("missing or duplicate name section");
  const names = new Map<number, string>();
  const decoder = new TextDecoder("utf8", { fatal: true, ignoreBOM: true });
  for (const { id, payload } of sections(new Uint8Array(ns[0]!)))
    if (id === 1) {
      const r = new Reader(payload);
      for (let n = r.u32(); n--; ) {
        const index = r.u32();
        if (names.has(index)) throw new Error("duplicate function index");
        names.set(index, decoder.decode(r.blob()));
      }
      if (r.pos !== payload.length) throw new Error("invalid name section");
    }
  return names;
}

function decodeCode(bytes: Uint8Array, branches: boolean, names?: ReadonlyMap<number, string>) {
  const parts = sections(bytes.subarray(8));
  const section = parts.find((s) => s.id === 10);
  if (!section) throw new Error("missing code section");
  const r = new Reader(section.payload);
  const functions = Array.from({ length: r.u32() }, (_, j) => {
    const body = r.blob(),
      start = r.pos - body.length;
    return {
      j,
      name: names?.get(j) ?? "",
      body,
      start,
      offsets: [] as number[],
      opcodes: [] as number[],
      depths: new Map<number, number>(),
      refs: [] as CodeImmediate[],
    };
  });
  const immediate = new Reader(section.payload);
  const refs = codeImmediates(
    section.payload,
    (offset, op, sub, j) => {
      const f = functions[j]!;
      if (op === 4 || (branches && op === 13)) f.offsets.push(offset - f.start);
      if (!branches) return;
      if (op === OP.br || op === OP.br_if) {
        immediate.pos = offset + 1;
        f.depths.set(f.opcodes.length, immediate.u32());
      }
      f.opcodes.push(sub === undefined ? op : 256 * (1 + sub) + op);
    },
    !branches,
  );
  // Only relocation-aware training needs the list of index immediates.
  let index = 0;
  for (const f of functions)
    while (index < refs.length && refs[index]!.offset < f.start + f.body.length) {
      const ref = refs[index++]!;
      f.refs.push({ ...ref, offset: ref.offset - f.start });
    }
  return { parts, functions, codeOffset: section.offset + 8 };
}

function centers({ opcodes }: Pick<Body, "opcodes">) {
  const sites: number[] = [];
  for (const [i, op] of opcodes.entries()) if (op === 4 || op === 13) sites.push(i);
  return sites;
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("invalid Wasm branch profile");
}

function validateProfile(profile: WasmBranchProfile) {
  check(profile?.schema === "wasmgc-branch-hints-v1" && Array.isArray(profile.functions));
  for (const [sites, width] of [
    [profile.hotCalls, 3],
    [profile.outlinedCalls, 3],
    [profile.typedBranches, 4],
  ] as const) {
    if (sites === undefined) continue;
    check(Array.isArray(sites));
    for (const edge of sites)
      check(Array.isArray(edge) && edge.length === width && edge.every((i) => Number.isSafeInteger(i) && i >= 0));
  }
  for (const f of profile.functions) {
    check(
      typeof f?.name === "string" &&
        f.name.length &&
        Array.isArray(f.opcodes) &&
        f.opcodes.at(-1) === 11 &&
        Array.isArray(f.directions),
    );
    if (f.coldArms !== undefined) check(Array.isArray(f.coldArms) && f.coldArms.length === f.directions.length);
    let depth = 1,
      hints = 0;
    for (const op of f.opcodes) {
      check(
        depth > 0 &&
          Number.isInteger(op) &&
          op >= 0 &&
          (op <= 0x15 ||
            (op >= 0x18 && op <= 0x1c) ||
            (op >= 0x1f && op <= 0xc4) ||
            (op >= 0xd0 && op <= 0xd6) ||
            (op >= 256 &&
              ((op % 256 === 0xfb && op < 32 * 256) ||
                (op % 256 === 0xfc && op < 19 * 256) ||
                (op % 256 === 0xfd && isDecodedSimdOpcode(Math.floor(op / 256) - 1))))),
      );
      if (op === 4 || op === 13) {
        if (f.coldArms) {
          const mask = f.coldArms[hints]!;
          check(Number.isInteger(mask) && mask >= 0 && mask <= (op === 4 ? 3 : 0));
        }
        hints++;
      }
      if (opensBlock(op)) depth++;
      if (closesBlock(op)) depth--;
    }
    check(!depth && hints === f.directions.length);
    for (const bit of f.directions) check(bit === 0 || bit === 1 || bit === null);
  }
}
const key = (f: Body) => JSON.stringify([f.name, f.opcodes]);
function index<T extends Body>(functions: readonly T[], training = false) {
  const exact = new Map<string, T | null>(),
    names = new Map<string, T | null>();
  for (const f of functions) {
    const id = key(f);
    if (training && exact.has(id)) throw new Error("duplicate Wasm branch profile entry");
    exact.set(id, exact.has(id) ? null : f);
    names.set(f.name, names.has(f.name) ? null : f);
  }
  return { exact, names };
}

// Longest window first. A conflict or missing direction in training is a
// veto, not an invitation to accept a shorter context.
function matchWindows(source: Sample, target: Body) {
  const from = centers(source),
    to = centers(target);
  const matches = new Map<number, Direction>();
  for (const n of [64, 32, 16, 8]) {
    if (Math.min(source.opcodes.length, target.opcodes.length) < 2 * n + 1) continue;
    const window = (f: Body, p: number) =>
      f.opcodes.slice(Math.max(0, p - n), p + n + 1).join(",") + "@" + Math.min(n, p);
    const lookup = new Map<string, Direction>();
    for (const [i, p] of from.entries()) {
      const id = window(source, p),
        hint = source.directions[i]!;
      lookup.set(id, lookup.has(id) && lookup.get(id) !== hint ? null : hint);
    }
    for (const [i, p] of to.entries()) {
      if (matches.has(i)) continue;
      const hint = lookup.get(window(target, p));
      if (hint !== undefined) matches.set(i, hint);
    }
    if (matches.size === to.length) break;
  }
  return to.map((_, i) => matches.get(i) ?? null);
}

/** Apply training hints after the last optimizer round. Profiles without
 * explicit call sites, typed branches or cold masks change metadata only. Every alternative stays executable. */
export function applyWasmBranchProfile(
  binary: Uint8Array,
  profile: WasmBranchProfile,
): { binary: Uint8Array; hints: number; functions: number } {
  validateProfile(profile);
  const samples = index(profile.functions, true);
  const input = inspectWasmCode(binary);
  const expanded = profile.hotCalls?.length ? inlineHotCalls(binary, input, profile.hotCalls) : binary;
  const inlined = expanded === binary ? input : inspectWasmCode(expanded);
  const typed = profile.typedBranches?.length
    ? specializeTypedBranches(expanded, inlined, profile.typedBranches)
    : expanded;
  const target = typed === expanded ? inlined : inspectWasmCode(typed),
    targets = index(target.functions);
  const split = outlineProfiledArms(typed, target, samples.exact, targets.exact);
  const output = split ? inspectWasmCode(split.binary) : target;
  const directions = output.functions.map(({ j }) => {
    const fn = target.functions[j];
    if (!fn) return; // new helpers do not inherit hints from any caller
    const id = key(fn);
    const directions = samples.exact.get(id)?.directions;
    if (directions && targets.exact.get(id) === fn) {
      const removed = split?.removed.get(j);
      return removed?.size ? directions.filter((_, i) => !removed.has(i)) : directions;
    }
    const source = samples.names.get(fn.name);
    if (source && targets.names.get(fn.name) === fn) return matchWindows(source, fn);
  });
  if (split && profile.outlinedCalls?.length) {
    const copied = new Map<number, Direction[]>();
    const late = inlineHotCalls(split.binary, output, profile.outlinedCalls, { directions, copied });
    if (late !== split.binary)
      return writeBranchHints(late, inspectWasmCode(late), ({ j }) => copied.get(j) ?? directions[j]);
  }
  return writeBranchHints(split?.binary ?? typed, output, ({ j }) => directions[j]);
}

export function outlineProfiledArms(
  binary: Uint8Array,
  code: WasmCode,
  samples: ReadonlyMap<string, Sample | null>,
  targets = index(code.functions).exact,
) {
  const masks = new Map<number, readonly number[]>();
  for (const [id, fn] of targets) {
    const mask = samples.get(id)?.coldArms;
    if (fn && mask?.some(Boolean)) masks.set(fn.j, mask);
  }
  return outlineColdArms(binary, code, masks);
}

const contextWindows = [12, 6, 3, 1] as const;
type Votes = [zero: number, one: number];

export interface WasmBranchContextProfile {
  readonly schema: "wasmgc-branch-context-v1";
  readonly votes: ReadonlyMap<string, Readonly<Votes>>;
}

function contextKey(opcodes: readonly number[], center: number, before: number) {
  const start = Math.max(0, center - before);
  return [before, center - start, ...opcodes.slice(start, center + 1 + Math.ceil(before / 2))].join(":");
}

/** Aggregate observed directions across named training code, without retaining its function names. */
export function trainWasmBranchContexts(profile: WasmBranchProfile): WasmBranchContextProfile {
  validateProfile(profile);
  index(profile.functions, true);
  const votes = new Map<string, Votes>();
  for (const { opcodes, directions } of profile.functions) {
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
  return { schema: "wasmgc-branch-context-v1", votes };
}

/** Apply aggregate training hints to a stripped standalone module. The first
 * context with enough votes decides whether to add a hint or abstain. */
export function applyWasmBranchContexts(binary: Uint8Array, profile: WasmBranchContextProfile) {
  check(profile?.schema === "wasmgc-branch-context-v1" && profile.votes instanceof Map);
  const mod = standaloneModule(binary, true);
  if (WebAssembly.Module.customSections(mod, "name").length)
    throw new Error("expected stripped module without a name section");
  const target = decodeCode(binary, true);
  return writeBranchHints(binary, target, (fn) =>
    centers(fn).map((center): Direction => {
      for (const before of contextWindows) {
        const counts = profile.votes.get(contextKey(fn.opcodes, center, before));
        if (!counts) continue;
        const [zero, one] = counts;
        const total = zero + one;
        if (total < 4) continue;
        if (Math.max(zero, one) < 0.9 * total) return null;
        return one > zero ? 1 : 0;
      }
      return null;
    }),
  );
}

/** Hints for an optimized module without a trained profile. Imports and names do not matter. What the module already
 * says about a branch stays: the compiler knew it, or an earlier optimizer run left it. */
export function applyStaticBranchHints(binary: Uint8Array, target: "linear" | "wasmgc" = "linear") {
  const mod = new WebAssembly.Module(Uint8Array.from(binary));
  const imported = WebAssembly.Module.imports(mod).filter(({ kind }) => kind === "function").length;
  const known = readBranchHints(mod);
  const plain = withoutBranchHints(binary);
  const directionsFor = (fn: WasmCode["functions"][number]): Direction[] => {
    const guesses =
      target === "wasmgc"
        ? centers(fn).map((i) => referenceBranchDirection(fn.opcodes, i))
        : staticBranchDirections(fn);
    const prior = known.get(imported + fn.j);
    if (prior) {
      const byOffset = new Map(prior.map(({ offset, usually }) => [offset, usually]));
      return fn.offsets.map((offset, i) => byOffset.get(offset) ?? guesses[i]!);
    }
    return guesses;
  };
  return writeBranchHints(plain, decodeCode(plain, true), directionsFor, imported);
}

/** The module without its hints, which are those of the compiler and of an earlier optimizer run. */
export function withoutBranchHints(binary: Uint8Array) {
  const parts = sections(binary.subarray(8));
  const kept = parts.filter(({ id, payload }) => id !== 0 || customName(payload) !== BRANCH_HINT_SECTION);
  if (kept.length === parts.length) return binary;
  const out = new WasmEncoder();
  out.bytes(binary.subarray(0, 8));
  for (const { id, payload } of kept) out.section(id, (s) => s.bytes(payload));
  return out.finish();
}

type WasmCode = ReturnType<typeof decodeCode>;

function writeBranchHints(
  binary: Uint8Array,
  target: WasmCode,
  directionsFor: (fn: WasmCode["functions"][number]) => readonly Direction[] | undefined,
  imported = 0,
) {
  const hinted = new Map<number, BranchHint[]>();
  let hints = 0;
  for (const fn of target.functions) {
    const directions = directionsFor(fn) ?? [];
    const branches = fn.offsets.flatMap((offset, i) => {
      const usually = directions[i] ?? null;
      return usually === null ? [] : [{ offset, usually }];
    });
    if (branches.length === 0) continue;
    hinted.set(imported + fn.j, branches);
    hints += branches.length;
  }
  if (!hints) return { binary, hints, functions: 0 };
  const out = new WasmEncoder();
  out.bytes(binary.subarray(0, target.codeOffset));
  writeBranchHintSection(hinted, out);
  out.bytes(binary.subarray(target.codeOffset));
  return { binary: out.finish(), hints, functions: hinted.size };
}
