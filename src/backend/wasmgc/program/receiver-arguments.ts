// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import {
  isTailCall,
  type AnyInstr,
  isLocalAccess,
  replaceChildren,
  walkChildren,
  walkInstructionDag,
} from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { callOperands, operandPlace } from "./call-operands.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";

import { forwardAsciiWordProofs, type AsciiWordProofLayout, type AsciiWordValueSite } from "./ascii-word-proofs.js";
import { nativeCursorReceiver } from "./receiver-helper-sites.js";
import { cursorLiteralArguments } from "./cursor-literal-arguments.js";
import { asciiClassTables } from "./ascii-class-table.js";
import {
  codeRows,
  LOCAL_WRITES,
  localsWritten,
  rowsOf,
  seek,
  sharedIn,
  siteAt,
  valuesIn,
} from "../../../wasm/physical/code-columns.js";

const CALLS_AND_VALUES = seek(["call", "return_call", "function.value"]);

export interface ReceiverArgumentLayout {
  readonly receiverType: number;
  readonly field: number;
  readonly misses: number;
  readonly receiver: number;
  readonly sloppyReceiver?: number;
  readonly propMap: number;
  readonly cursorReceivers?: ReadonlyMap<number, number>;
  readonly wordProof?: AsciiWordProofLayout;
}
export interface ReceiverViewPair {
  readonly receiver: number;
  readonly view: number;
}

type ReceiverPairIncoming =
  | { readonly kind: "unknown" }
  | {
      readonly kind: "projected";
      readonly pair: ReceiverViewPair;
      readonly layoutId: number;
    }
  | {
      readonly kind: "forwarded";
      readonly pair: ReceiverViewPair;
      readonly layoutId: number;
      readonly source: number;
      readonly sourcePair: ReceiverViewPair;
    };

export interface ReceiverPairEntry {
  readonly arity: number;
  readonly pair: ReceiverViewPair;
  readonly layoutId: number;
  readonly incoming: readonly ReceiverPairIncoming[];
  readonly unknownEntry?: boolean;
}

const matchingReceiverPair = (a: ReceiverViewPair, b: ReceiverViewPair) =>
  a.receiver === b.receiver && a.view === b.view;

/** Include all incoming direct edges, including unproved ones. A projected
 * edge supplies this receiver's immutable field on a subtype hit and the
 * authenticated private miss sentinel otherwise. Before deriving a receiver
 * subtype, the consumer must check that the supplied view is both non-null
 * and distinct from that sentinel. Arbitrary placeholders are unknown edges.
 * A forwarded edge proves that both operands are the source entry's pair.
 * Mark address-taken or otherwise externally reachable entries as unknown. */
export function proveForwardedReceiverPairs(entries: readonly (ReceiverPairEntry | undefined)[]): ReadonlySet<number> {
  const validIndex = (index: number, limit: number) => Number.isSafeInteger(index) && index >= 0 && index < limit;
  const valid = entries.map(
    (entry) =>
      entry !== undefined &&
      Number.isSafeInteger(entry.arity) &&
      Number.isSafeInteger(entry.layoutId) &&
      entry.layoutId >= 0 &&
      validIndex(entry.pair.receiver, entry.arity) &&
      validIndex(entry.pair.view, entry.arity) &&
      entry.pair.receiver !== entry.pair.view,
  );
  const grounded = new Set<number>();
  const poisoned = new Set<number>();
  const consumers: (number[] | undefined)[] = [];
  for (const [id, entry] of entries.entries()) {
    if (!entry || !valid[id]) continue;
    if (entry.unknownEntry) poisoned.add(id);
    for (const edge of entry.incoming) {
      if (edge.kind === "unknown" || edge.layoutId !== entry.layoutId || !matchingReceiverPair(edge.pair, entry.pair)) {
        poisoned.add(id);
      } else if (edge.kind === "projected") grounded.add(id);
      else if (
        validIndex(edge.source, entries.length) &&
        valid[edge.source] &&
        entries[edge.source]!.layoutId === entry.layoutId &&
        matchingReceiverPair(edge.sourcePair, entries[edge.source]!.pair)
      )
        (consumers[edge.source] ??= []).push(id);
      else poisoned.add(id);
    }
  }
  // Seeds establish reachability, including through recursive forwarding.
  // A second forward walk removes every entry that depends on a bad edge or
  // an ungrounded predecessor. A seed cannot override either of those.
  for (const id of grounded) for (const consumer of consumers[id] ?? []) grounded.add(consumer);
  for (const [id, entry] of entries.entries()) if (entry && !grounded.has(id)) poisoned.add(id);
  for (const id of poisoned) for (const consumer of consumers[id] ?? []) poisoned.add(consumer);
  for (const id of poisoned) grounded.delete(id);
  return grounded;
}

export interface ReceiverPairTransfers {
  /** Appended parameters and preserved original operands. */
  inherit(original: number, entry: number): void;
  /** The new call forwards the exact source parameter pair. */
  forward(caller: number, invoke: NeutralInstr | undefined, parameters?: readonly number[]): void;
  /** Both already evaluated pair operands stay unchanged. */
  redirect(original: NeutralInstr | undefined, invoke: NeutralInstr, parameters?: readonly number[]): void;
}

interface ReceiverPairCall {
  readonly caller: number;
  readonly target: number;
  readonly kind: "projected" | "forwarded" | "moved";
}

// A call keeps its proof only in the function for which it was constructed.
// A copied call in a new context, a new caller, or an exposed entry is unknown.
function receiverPairCensus(
  mod: PhysicalModuleStorage<NeutralInstr>,
  layout: ReceiverArgumentLayout,
  pairs: ReadonlyMap<number, ReceiverViewPair>,
  moved: ReadonlyMap<number, number>,
  origins: ReadonlyMap<number, number>,
  knownCalls: WeakMap<NeutralInstr, ReceiverPairCall>,
): ReadonlyMap<number, ReceiverViewPair> {
  const roots = new Set<number>();
  const index = (id: number) => physicalFunctionIndex(mod, id);
  for (const { desc } of mod.exports) if (desc.kind === "func") roots.add(index(desc.index));
  if (mod.startFuncIdx !== undefined) roots.add(index(mod.startFuncIdx));
  for (const elem of mod.elements) for (const id of elem.funcIndices) roots.add(index(id));
  for (const id of mod.declaredFuncRefs) roots.add(index(id));
  for (const { init } of mod.globals) for (const id of valuesIn(init)) roots.add(index(id));
  const edges = mod.functions.map((fn, owner) => {
    if (fn.exported) roots.add(owner);
    const direct: { op: NeutralInstr; target: number }[] = [];
    for (const row of rowsOf(fn.body, CALLS_AND_VALUES)) {
      const { op } = siteAt(row);
      if (op.op === "function.value") roots.add(index(op.function));
      else if (op.op === "call" || op.op === "return_call") direct.push({ op, target: index(op.funcIdx) });
    }
    return direct;
  });
  const live = new Set(roots);
  for (const caller of live) for (const { target } of edges[caller]!) live.add(target);
  const types = indexPhysicalTypes(mod.types).entries;
  const entries: ((ReceiverPairEntry & { incoming: ReceiverPairIncoming[] }) | undefined)[] = Array(
    mod.functions.length,
  );
  for (const [id, pair] of pairs) {
    if (!live.has(id)) continue;
    const sig = types[mod.functions[id]!.typeIdx]?.definition;
    if (sig?.kind !== "func" || !layoutType(sig.params[pair.view], layout)) continue;
    const unknownEntry =
      roots.has(id) ||
      localsWritten(mod.functions[id]!.body).some((local) => local === pair.receiver || local === pair.view);
    entries[id] = { pair, arity: sig.params.length, layoutId: layout.receiverType, unknownEntry, incoming: [] };
  }
  for (const caller of live)
    for (const { op, target } of edges[caller]!) {
      const entry = entries[target];
      if (!entry) continue;
      const proof = knownCalls.get(op);
      const movedOwner = proof?.kind === "moved" ? moved.get(proof.caller) : undefined;
      const expected = movedOwner ?? proof?.caller;
      if (!proof || proof.target !== target || (expected !== caller && origins.get(caller) !== expected))
        entry.incoming.push({ kind: "unknown" });
      else if (proof.kind === "projected" || (proof.kind === "moved" && movedOwner === undefined))
        entry.incoming.push({ kind: "projected", pair: entry.pair, layoutId: entry.layoutId });
      else {
        const sourcePair = entries[caller]?.pair;
        entry.incoming.push(
          sourcePair
            ? {
                kind: "forwarded",
                pair: entry.pair,
                layoutId: entry.layoutId,
                source: caller,
                sourcePair,
              }
            : { kind: "unknown" },
        );
      }
    }
  return new Map([...proveForwardedReceiverPairs(entries)].map((id) => [id, entries[id]!.pair]));
}

type Signature = (index: number) => FuncTypeDef | undefined;
type Target = (o: NeutralInstr | undefined) => number | undefined;
type Block = Extract<NeutralInstr, { op: "block" }>;
const local = (o: NeutralInstr | undefined, i: number) => o?.op === "local.get" && o.index === i;
export const layoutType = (type: ValType | undefined, d: Pick<ReceiverArgumentLayout, "propMap">) =>
  type?.kind === "ref_null" && type.typeIdx === d.propMap;

export function layoutLoad(
  ops: readonly NeutralInstr[],
  i: number,
  owner: number,
  d: Pick<ReceiverArgumentLayout, "receiverType" | "field" | "misses" | "propMap">,
): boolean {
  const [base, test, branch] = ops.slice(i - 2, i + 1);
  if (
    !local(base, owner) ||
    test?.op !== "object.is" ||
    test.type !== d.receiverType ||
    branch?.op !== "if" ||
    branch.blockType.kind !== "val" ||
    !layoutType(branch.blockType.type, d)
  )
    return false;
  const [a, c, f] = branch.then;
  const miss = branch.else?.[0];
  return (
    branch.then.length === 3 &&
    local(a, owner) &&
    c?.op === "object.as" &&
    !c.nullable &&
    c.type === d.receiverType &&
    f?.op === "record.get" &&
    f.type === d.receiverType &&
    f.field === d.field &&
    branch.else?.length === 1 &&
    miss?.op === "global.get" &&
    miss.index === d.misses
  );
}

// Match exactly the prologue installed by receiver-layout. The immutable
// reference points at live cells. Retiring a binding clears the same vector.
function receiverView(fn: WasmFunction<NeutralInstr>, sig: FuncTypeDef, d: ReceiverArgumentLayout, target: Target) {
  const [arg, receiver, owner, , , , save] = fn.body;
  const normalizer = target(receiver);
  const n = sig.params.length;
  if (
    arg?.op !== "local.get" ||
    sig.params[arg.index]?.kind !== "anyref" ||
    normalizer === undefined ||
    (normalizer !== d.receiver && normalizer !== d.sloppyReceiver) ||
    owner?.op !== "local.set" ||
    fn.locals[owner.index - n]?.type.kind !== "anyref" ||
    !layoutLoad(fn.body, 5, owner.index, d) ||
    save?.op !== "local.set" ||
    !layoutType(fn.locals[save.index - n]?.type, d)
  )
    return;
  const rest = fn.body.slice(7);
  const isSloppy = normalizer !== d.receiver;
  let unsafe = false,
    used = false,
    readsArgument = false;
  walkInstructionDag(rest, (op) => {
    if (isTailCall(op)) unsafe = true;
    if (!isLocalAccess(op)) return;
    readsArgument ||= op.index === arg.index;
    if (op.op !== "local.get" && (op.index === owner.index || op.index === save.index || op.index === arg.index))
      unsafe = true;
    used ||= op.index === save.index;
  });
  if (unsafe || !used) return;
  // Sloppy code can have another receiver than its caller passed.
  const same = isSloppy ? [owner.index] : [owner.index, arg.index];
  const readsBoth = isSloppy && readsArgument;
  return { fn, sig, owner: owner.index, argument: arg.index, layout: save.index, rest, same, isSloppy, readsBoth };
}
type View = NonNullable<ReturnType<typeof receiverView>>;

/**
 * The function that keeps the original signature and leaves the work to the entry (`enter`). (#10003) The entry has one
 * place for the receiver that the caller passed and the one that sloppy code binds. Where the function reads both, only
 * an object with a layout is surely the same in both, so every other receiver takes the original body.
 */
function originalFunction(
  { fn, sig, owner, argument, layout, isSloppy, readsBoth }: View,
  d: ReceiverArgumentLayout,
  enter: () => NeutralInstr,
): WasmFunction<NeutralInstr> {
  const n = sig.params.length;
  const prologue = fn.body.slice(0, 7);
  const pass = (receiver: number, view: number): NeutralInstr[] => [
    ...sig.params.map((_, i) => get(i === argument ? receiver : i)),
    get(view),
    enter(),
  ];
  if (readsBoth)
    return {
      ...fn,
      body: [
        ...prologue,
        get(argument),
        { op: "object.is", type: d.receiverType },
        { op: "if", blockType: { kind: "empty" }, then: [...pass(argument, layout), { op: "return" }] },
        ...fn.body.slice(7),
      ],
    };
  const extra = [owner, layout];
  return {
    ...fn,
    locals: extra.map((l) => fn.locals[l - n]!),
    body: [
      ...remapReceiverLocals(prologue, (l) => (l < n ? l : n + extra.indexOf(l))),
      ...pass(isSloppy ? n : argument, n + 1),
    ],
  };
}

/** The entry of a sloppy function takes an object. Sloppy code always has one as its receiver, strict code may not. */
const mayEnter = (caller: Pick<View, "isSloppy">, callee: View): boolean => caller.isSloppy || !callee.isSloppy;

// Require the private method-tag test and both original miss branches.
// The original dispatcher and the closure argument remain untouched.
export function guardedBridge(block: Block, types: ReturnType<typeof indexPhysicalTypes>["entries"]) {
  const [arg, test, eqz, miss, again, cast, read, tag, ne, wrong] = block.body;
  if (
    block.blockType.kind !== "empty" ||
    !local(arg, 1) ||
    test?.op !== "object.is" ||
    eqz?.op !== "i32.eqz" ||
    miss?.op !== "br_if" ||
    miss.depth !== 0 ||
    !local(again, 1) ||
    cast?.op !== "object.as" ||
    cast.nullable ||
    cast.type !== test.type ||
    read?.op !== "record.get" ||
    read.type !== test.type ||
    tag?.op !== "i32.const" ||
    ne?.op !== "i32.ne" ||
    wrong?.op !== "br_if" ||
    wrong.depth !== 0
  )
    return false;
  const def = types[test.type]?.definition;
  const carrier = def?.kind === "sub" ? def.type : def;
  const field = carrier?.kind === "struct" ? carrier.fields[read.field] : undefined;
  return field?.mutable === false && field.type.kind === "i32";
}

/** The local that operand `fromEnd` of the instruction at `ops[at]` reads (`operandPlace`), and where. */
export function operand(
  ops: NeutralInstr[],
  at: number,
  fromEnd: number,
  signature: Signature,
  target: (o: NeutralInstr) => number | undefined,
  mode?: "preserveStores",
) {
  const place = operandPlace(ops, at, fromEnd, signature, target, mode);
  const read = place === undefined ? undefined : ops[place];
  return place !== undefined && read?.op === "local.get" ? { local: read.index, at: place } : undefined;
}

// Preserve a copied receiver only where the copy dominates. A shared
// instruction buffer can have multiple entry paths, so never inherit facts
// into it. Assignments from a child do not establish facts at its join.
function receiverAliases({ rest, same }: Pick<View, "rest" | "same">) {
  const writes = new Map<number, number>();
  const shared = sharedIn(rest);
  for (const row of rowsOf(rest, LOCAL_WRITES)) {
    const written = codeRows().operand[row]!;
    writes.set(written, (writes.get(written) ?? 0) + 1);
  }
  interface Alias {
    local: number;
    before: Alias | undefined;
  }
  interface Facts {
    assignments: Map<number, number>;
    inherited: Alias | undefined;
  }
  const starts = new WeakMap<NeutralInstr[], Facts>();
  const pending: { ops: NeutralInstr[]; inherited: Alias | undefined }[] = [{ ops: rest, inherited: undefined }];
  while (pending.length) {
    const { ops, inherited } = pending.pop()!;
    if (starts.has(ops)) continue;
    const assignments = new Map<number, number>();
    let next = shared.has(ops) ? undefined : inherited;
    starts.set(ops, { assignments, inherited: next });
    for (const [i, op] of ops.entries()) {
      if (
        (op.op === "local.set" || op.op === "local.tee") &&
        writes.get(op.index) === 1 &&
        same.some((receiver) => local(ops[i - 1], receiver))
      ) {
        assignments.set(op.index, i);
        next = { local: op.index, before: next };
      }
      walkChildren(op, (child) => pending.push({ ops: child, inherited: next }));
    }
  }
  return (ops: NeutralInstr[], source: ReturnType<typeof operand>) => {
    if (!source) return false;
    const { local, at } = source;
    if (same.includes(local)) return true;
    const facts = starts.get(ops);
    if ((facts?.assignments.get(local) ?? Infinity) < at) return true;
    for (let alias = facts?.inherited; alias; alias = alias.before) {
      if (alias.local === local) return true;
    }
    return false;
  };
}

// A physical instruction list can have several parents. Rewrite each list
// once per function, including exception handlers, without recursive descent.
export function rewriteReceiverBody<I extends AnyInstr>(
  body: I[],
  replace: (op: I, siblings: I[], index: number, out: I[]) => boolean,
): I[] {
  const result: I[] = [];
  const memo = new WeakMap<I[], I[]>([[body, result]]);
  const stack = [{ input: body, output: result, next: 0 }];
  while (stack.length) {
    const frame = stack[stack.length - 1]!;
    if (frame.next === frame.input.length) {
      stack.pop();
      continue;
    }
    const at = frame.next++;
    const op = frame.input[at]!;
    if (replace(op, frame.input, at, frame.output)) continue;
    const depth = stack.length;
    frame.output.push(
      // The lists are filled later, so nothing can be compared yet.
      replaceChildren(op, (input) => {
        const known = memo.get(input);
        if (known) return known;
        const output: I[] = [];
        memo.set(input, output);
        // Process sibling arms in source order for stable function numbering.
        stack.splice(depth, 0, { input, output, next: 0 });
        return output;
      }),
    );
  }
  return result;
}

export function remapReceiverLocals<I extends AnyInstr>(ops: I[], map: (i: number) => number): I[] {
  return rewriteReceiverBody(ops, (op, _ops, _at, out) => {
    if (!isLocalAccess(op)) return false;
    out.push({ ...op, index: map(op.index) });
    return true;
  });
}

/** Substitute the argument only at compiler-authenticated vector loads.
 * The original entry passes null and takes the original extraction there.
 * The unresolved vector remains a sentinel for the existing cell guards. */
function cursorProjection(
  fn: WasmFunction<NeutralInstr>,
  sig: FuncTypeDef,
  d: ReceiverArgumentLayout,
  owner: number,
): NeutralInstr[] | undefined {
  const n = sig.params.length;
  if (sig.params[0]?.kind !== "anyref" || sig.results.length !== 1) return;
  let changed = false;
  const body = rewriteReceiverBody(fn.body, (op, ops, i, out) => {
    const save = ops[i + 1];
    if (
      op.op === "if" &&
      save?.op === "local.set" &&
      layoutType(fn.locals[save.index - n]?.type, d) &&
      layoutLoad(ops, i, owner, d)
    ) {
      const prefix = out.splice(out.length - 2, 2);
      out.push(
        get(n),
        { op: "object.is_null" },
        {
          op: "if",
          blockType: op.blockType,
          then: [...prefix, { ...op, then: [get(owner + 1), ...op.then.slice(1)] }],
          else: [get(n)],
        },
      );
      changed = true;
      return true;
    }
    if (!isLocalAccess(op) || op.index < n) return false;
    out.push({ ...op, index: op.index + 1 });
    return true;
  });
  return changed ? body : undefined;
}

interface ReceiverAdapter {
  readonly index: number;
  readonly sig: FuncTypeDef;
  readonly call: number;
  readonly argument: number;
}

function findBridges(
  functions: WasmFunction<NeutralInstr>[],
  types: ReturnType<typeof indexPhysicalTypes>["entries"],
  views: ReadonlyMap<number, View>,
  signature: Signature,
  target: Target,
) {
  const bridges = new Map<
    number,
    { entry: number; call: number; block: Block; sig: FuncTypeDef; adapter?: ReceiverAdapter }
  >();
  const targets = new Map<number, { entry: number; argument: number; adapter?: ReceiverAdapter } | undefined>();
  const resolve = (index: number) => {
    if (targets.has(index)) return targets.get(index);
    const direct = views.get(index);
    if (direct) return { entry: index, argument: direct.argument };
    targets.set(index, undefined);
    // A closure-value adapter can drop or reorder parameters. Keep its exact
    // projection and forward the vector for the parameter that reaches this.
    const fn = functions[index],
      sig = signature(index);
    if (!fn || !sig || fn.exported || fn.locals.length || fn.body.at(-1)?.op !== "return") return;
    const call = fn.body.length - 2;
    const entry = target(fn.body[call]);
    if (entry === undefined) return;
    const view = views.get(entry);
    if (!view || call !== view.sig.params.length) return;
    for (let i = 0; i < call; i++) {
      const arg = fn.body[i]!;
      if (arg.op !== "local.get" || arg.index >= sig.params.length) return;
    }
    const arg = fn.body[view.argument];
    if (arg?.op !== "local.get" || sig.params[arg.index]?.kind !== "anyref") return;
    const proof = { entry, argument: arg.index, adapter: { index, sig, call, argument: arg.index } };
    targets.set(index, proof);
    return proof;
  };
  // The receiver used by the direct target must be parameter zero of the
  // wrapper. Keep its original guard, closure, hidden arguments and miss.
  for (const [i, fn] of functions.entries()) {
    const block = fn.body[0],
      sig = signature(i);
    if (
      !fn.name.startsWith("__guarded_method_") ||
      fn.exported ||
      fn.locals.length ||
      block?.op !== "block" ||
      sig?.params[0]?.kind !== "anyref" ||
      !guardedBridge(block, types)
    )
      continue;
    if (localsWritten(fn.body).includes(0)) continue;
    for (const [call, op] of block.body.entries()) {
      if (call < 10) continue;
      const callee = target(op);
      const proof = callee === undefined ? undefined : resolve(callee);
      if (!proof) continue;
      const params = proof.adapter?.sig.params ?? views.get(proof.entry)!.sig.params;
      if (operand(block.body, call, params.length - proof.argument, signature, target)?.local !== 0) continue;
      bridges.set(i, { entry: proof.entry, call, block, sig, adapter: proof.adapter });
      break;
    }
  }

  return bridges;
}

export interface ProfiledReceiverCalls {
  call(
    caller: number,
    operands: NeutralInstr[],
    receiver: number,
    callee: number,
    receiverArgument: number,
  ): { entry: number; layout: number; record?: (invoke: Extract<NeutralInstr, { op: "call" }>) => void } | undefined;
  finish(): void;
}

function analyzeReceiverArguments(mod: PhysicalModuleStorage<NeutralInstr>, d: ReceiverArgumentLayout) {
  const functions = mod.functions;
  const normalizer = functions[d.receiver]?.body;
  if (mod.imports.length || normalizer?.length !== 1 || !local(normalizer[0], 0)) return;
  const { types, target, signature } = callOperands(mod);
  const receiver = types[d.receiverType]?.definition;
  const slot = receiver?.kind === "struct" ? receiver.fields[d.field] : undefined;
  const misses = mod.globals[d.misses];
  if (
    slot?.mutable !== false ||
    // The immutable field can be non-null. Locals and method parameters
    // must still accept the original nullable fallback at a miss.
    (slot.type.kind !== "ref" && slot.type.kind !== "ref_null") ||
    slot.type.typeIdx !== d.propMap ||
    misses?.mutable !== false ||
    misses.type.kind !== "ref" ||
    misses.type.typeIdx !== d.propMap
  )
    return;
  const norm = signature(d.receiver);
  if (
    norm?.params.length !== 1 ||
    norm.params[0]?.kind !== "anyref" ||
    norm.results.length !== 1 ||
    norm.results[0]?.kind !== "anyref"
  )
    return;
  const views = new Map<number, View>();
  for (const [i, fn] of functions.entries()) {
    const sig = signature(i);
    if (!sig) continue;
    const v = receiverView(fn, sig, d, target);
    if (v) views.set(i, v);
  }
  const bridges = findBridges(functions, types, views, signature, target);
  if (!bridges.size) return;

  return { functions, types, receiver, target, signature, views, bridges };
}

function receiverPairTracking(mod: PhysicalModuleStorage<NeutralInstr>) {
  const pairs = new Map<number, ReceiverViewPair>();
  const knownCalls = new WeakMap<NeutralInstr, ReceiverPairCall>();
  const pairCall = (op: Extract<NeutralInstr, { op: "call" }>, caller: number, kind: ReceiverPairCall["kind"]) => {
    knownCalls.set(op, { caller, kind, target: op.funcIdx });
    return op;
  };
  const origins = new Map<number, number>();
  const passesPair = (source: ReceiverViewPair, target: ReceiverViewPair, parameters: readonly number[]) =>
    parameters[target.receiver] === source.receiver && parameters[target.view] === source.view;
  const pairTransfers: ReceiverPairTransfers = {
    inherit(original, entry) {
      const pair = pairs.get(original);
      if (pair) {
        pairs.set(entry, pair);
        origins.set(entry, origins.get(original) ?? original);
      }
    },
    forward(caller, invoke, parameters) {
      if (invoke?.op !== "call") return;
      const source = pairs.get(caller);
      const target = pairs.get(invoke.funcIdx);
      if (source && target && (!parameters || passesPair(source, target, parameters)))
        pairCall(invoke, caller, "forwarded");
    },
    redirect(original, invoke, parameters) {
      if (original?.op !== "call" || invoke.op !== "call") return;
      const source = physicalFunctionIndex(mod, original.funcIdx);
      const proof = knownCalls.get(original);
      const old = pairs.get(source);
      const next = pairs.get(invoke.funcIdx);
      if (
        proof?.target === source &&
        old &&
        next &&
        (parameters ? passesPair(old, next, parameters) : matchingReceiverPair(old, next))
      )
        knownCalls.set(invoke, { ...proof, target: invoke.funcIdx });
    },
  };

  return { pairs, knownCalls, pairCall, origins, pairTransfers };
}

// Each adapted method retains its public ABI. Guarded callers forward only
// the vector belonging to the very same receiver, never a cached field value.
export function passReceiverArguments(mod: PhysicalModuleStorage<NeutralInstr>, d: ReceiverArgumentLayout) {
  const analysis = analyzeReceiverArguments(mod, d);
  if (!analysis) return;
  const { functions, types, receiver, target, signature, views, bridges } = analysis;
  const { pairs, knownCalls, pairCall, origins, pairTransfers } = receiverPairTracking(mod);
  let next = types.length;
  const entries = new Map<number, number>(),
    wrappers = new Map<number, number>(),
    adapters = new Map<number, number>(),
    cursors = new Map<number, number | undefined>();
  const projected = new Map<number, NeutralInstr[]>();
  const extensions = new Map<FuncTypeDef, number>();
  const extend = (sig: FuncTypeDef) => {
    const prev = extensions.get(sig);
    if (prev !== undefined) return prev;
    extensions.set(sig, next);
    mod.types.push({
      kind: "func",
      params: [...sig.params, { kind: "ref_null", typeIdx: d.propMap }],
      results: sig.results,
    });
    return next++;
  };
  for (const [caller, v] of views) {
    const sameReceiver = receiverAliases(v);
    let changed = false;
    const body = rewriteReceiverBody(v.rest, (op, ops, k, out) => {
      const id = target(op);
      const bridge = id === undefined ? undefined : bridges.get(id);
      if (
        id === undefined ||
        !bridge ||
        !mayEnter(v, views.get(bridge.entry)!) ||
        // A projected argument can save a boxed value for later JS uses.
        // Keep that store in place. The alias proof applies at the original
        // receiver load, and the immutable view still contains live cells.
        !sameReceiver(ops, operand(ops, k, bridge.sig.params.length, signature, target, "preserveStores"))
      )
        return false;
      let wrapper = wrappers.get(id);
      if (wrapper === undefined) {
        let entry = entries.get(bridge.entry);
        if (entry === undefined) {
          entry = functions.push(views.get(bridge.entry)!.fn) - 1;
          entries.set(bridge.entry, entry);
        }
        let hit = entry;
        const adapter = bridge.adapter;
        if (adapter) {
          const existing = adapters.get(adapter.index);
          if (existing === undefined) {
            const fn = functions[adapter.index]!;
            const body = [...fn.body];
            body.splice(
              adapter.call,
              1,
              get(adapter.sig.params.length),
              pairCall({ op: "call", funcIdx: entry }, functions.length, "forwarded"),
            );
            pairs.set(functions.length, { receiver: adapter.argument, view: adapter.sig.params.length });
            hit = functions.push({ ...fn, name: fn.name + "__views", typeIdx: extend(adapter.sig), body }) - 1;
            adapters.set(adapter.index, hit);
          } else {
            hit = existing;
          }
        }
        const fn = functions[id]!,
          body = [...bridge.block.body];
        body.splice(
          bridge.call,
          1,
          get(bridge.sig.params.length),
          pairCall({ op: "call", funcIdx: hit }, functions.length, "forwarded"),
        );
        pairs.set(functions.length, { receiver: 0, view: bridge.sig.params.length });
        wrapper =
          functions.push({
            ...fn,
            name: fn.name + "__views",
            typeIdx: extend(bridge.sig),
            body: [{ ...bridge.block, body }, ...fn.body.slice(1)],
          }) - 1;
        wrappers.set(id, wrapper);
      }
      out.push(get(v.layout), pairCall({ ...op, op: "call", funcIdx: wrapper }, caller, "moved"));
      changed = true;
      return true;
    });
    if (changed) projected.set(caller, body);
  }
  for (const [i, body] of projected) {
    if (entries.has(i)) continue;
    const v = views.get(i)!;
    functions[i] = { ...v.fn, body: [...v.fn.body.slice(0, 7), ...body] };
  }
  const forwardCursors = (v: View, body: NeutralInstr[]) => {
    const base = receiver?.kind === "struct" ? receiver.superTypeIdx : undefined;
    if (!d.cursorReceivers?.size || base === undefined) return body;
    const sameReceiver = receiverAliases({ ...v, rest: body });
    return rewriteReceiverBody(body, (op, ops, k, out) => {
      const id = target(op);
      if (id === undefined) return false;
      const owner = d.cursorReceivers?.get(id);
      const sig = owner === undefined ? undefined : signature(id);
      if (!sig || !sameReceiver(ops, operand(ops, k, sig.params.length, signature, target))) return false;
      let cursor = cursors.get(id);
      if (!cursors.has(id)) {
        const native = functions[id]!;
        const projected =
          nativeCursorReceiver(native, base) === owner ? cursorProjection(native, sig, d, owner!) : undefined;
        if (projected) {
          cursor =
            functions.push({
              ...native,
              name: native.name + "__views",
              typeIdx: extend(sig),
              exported: false,
              body: projected,
            }) - 1;
          functions[id] = {
            ...native,
            locals: [],
            body: [
              ...sig.params.map((_, i) => get(i)),
              { op: "object.null", type: d.propMap },
              { op: "call", funcIdx: cursor },
            ],
          };
        }
        cursors.set(id, cursor);
      }
      if (cursor === undefined) return false;
      out.push(get(v.layout), { op: "call", funcIdx: cursor });
      return true;
    });
  };
  const installEntry = (i: number, entry: number, v: View, body: NeutralInstr[]) => {
    const n = v.sig.params.length;
    pairs.set(entry, { receiver: v.argument, view: n });
    functions[entry] = {
      ...v.fn,
      name: v.fn.name + "__views",
      exported: false,
      typeIdx: extend(v.sig),
      body: remapReceiverLocals(body, (l) => (l < n ? l : l === v.owner ? v.argument : l === v.layout ? n : l + 1)),
    };
    functions[i] = originalFunction(v, d, () => pairCall({ op: "call", funcIdx: entry }, i, "projected"));
  };
  for (const [i, entry] of entries) {
    const v = views.get(i)!;
    installEntry(i, entry, v, forwardCursors(v, projected.get(i) ?? v.rest));
  }

  function profiledCalls(written: ReadonlyMap<number, number> | undefined): ProfiledReceiverCalls {
    const sources = new Map<number, Pick<View, "argument" | "layout" | "isSloppy">>();
    for (const [original, entry] of entries) {
      const v = views.get(original)!;
      const source = { argument: v.argument, layout: v.sig.params.length, isSloppy: v.isSloppy };
      sources.set(entry, source);
      const writtenEntry = written?.get(entry);
      if (writtenEntry !== undefined) sources.set(writtenEntry, source);
    }
    const aliases = new Map<number, ReturnType<typeof receiverAliases>>();
    const planned = new Map<number, { view: View; entry: number }>();
    return {
      call(caller, operands, local, callee, receiverArgument) {
        const source = sources.get(caller);
        if (!source) return;
        let sameReceiver = aliases.get(caller);
        if (!sameReceiver) {
          sameReceiver = receiverAliases({
            rest: functions[caller]!.body,
            same: [source.argument],
          });
          aliases.set(caller, sameReceiver);
        }
        // The original receiver operand is the first stack push of the
        // typed dispatch arm. Later processing never re-evaluates it.
        if (!sameReceiver(operands, { local, at: 0 })) return;

        const forward = (entry: number) => ({
          entry,
          layout: source.layout,
          record: (invoke: Extract<NeutralInstr, { op: "call" }>) => pairCall(invoke, caller, "forwarded"),
        });
        const previous = planned.get(callee);
        const known = entries.get(callee) ?? previous?.entry;
        const sig = signature(callee);
        const view =
          known === undefined
            ? sig && receiverView(functions[callee]!, sig, d, target)
            : (previous?.view ?? views.get(callee));
        if (view?.argument !== receiverArgument || !mayEnter(source, view)) return;
        if (known !== undefined) return forward(known);
        const entry = functions.push(view.fn) - 1;
        planned.set(callee, { view, entry });
        return forward(entry);
      },
      finish() {
        if (planned.size) next = indexPhysicalTypes(mod.types).entries.length;
        for (const [callee, { view, entry }] of planned) {
          // Typed calls may also have been added to the target body before
          // this late entry is materialized. They leave its prologue intact.
          const current = functions[callee]!;
          const v = { ...view, fn: current };
          installEntry(callee, entry, v, current.body.slice(7));
        }
      },
    };
  }
  const direct = new Map<number, { entry: number; receiver: number; call: number }>();
  const adapted = new Map<number, { adapter: number; entry: number; call: number }>();
  for (const [id, wrapper] of wrappers) {
    const bridge = bridges.get(id)!;
    const entry = entries.get(bridge.entry)!;
    // The following peepholes require the method body directly at the hit.
    if (bridge.adapter) {
      adapted.set(wrapper, { adapter: adapters.get(bridge.adapter.index)!, entry, call: bridge.call + 1 });
      continue;
    }
    const view = views.get(bridge.entry)!;
    direct.set(wrapper, { entry, receiver: view.argument, call: bridge.call + 1 });
  }
  let wordValues: AsciiWordValueSite[] | undefined;
  if (d.wordProof) {
    const dispatch = cursors.get(d.wordProof.dispatch);
    const wordEntry = cursors.get(d.wordProof.wordEntry);
    if (dispatch !== undefined && wordEntry !== undefined)
      wordValues = forwardAsciiWordProofs(mod, d.wordProof, dispatch, wordEntry, direct);
    const helpers = new Map<number, number>();
    if (dispatch !== undefined) helpers.set(d.wordProof.dispatch, dispatch);
    if (wordEntry !== undefined) helpers.set(d.wordProof.wordEntry, wordEntry);
    const classes = asciiClassTables(mod);
    const signatures = indexPhysicalTypes(mod.types).entries;
    for (const [target, constants] of cursorLiteralArguments(mod, helpers, d.wordProof.hashedString)) {
      const fn = functions[target]!;
      const sig = signatures[fn.typeIdx]?.definition;
      const optimized =
        sig?.kind === "func"
          ? classes(fn, sig.params.length, target === dispatch ? "dispatch" : "word", constants)
          : fn;
      functions[target] = {
        ...optimized,
        body: rewriteReceiverBody(optimized.body, (op, _ops, _at, out) => {
          const constant = op.op === "local.get" ? constants.get(op.index) : undefined;
          if (constant?.op !== "global.get") return false;
          out.push(constant);
          return true;
        }),
      };
    }
  }
  return {
    entries,
    direct,
    adapted,
    cursors,
    profiledCalls,
    wordValues,
    pairTransfers,
    receiverPairs: (physical: PhysicalModuleStorage<NeutralInstr>) =>
      receiverPairCensus(physical, d, pairs, entries, origins, knownCalls),
  };
}

// Grouped comparisons need the direct edge from each checked wrapper.
// Read the current projected bodies after grouping, then retire only the
// edges actually folded so later passes cannot reuse a stale call site.
export function inlineReceiverPredicates(
  mod: PhysicalModuleStorage<NeutralInstr>,
  direct: NonNullable<ReturnType<typeof passReceiverArguments>>["direct"],
) {
  const inlined = new Map<number, number>();
  const { signature, target } = callOperands(mod);
  for (const [wrapper, { entry }] of direct) {
    const fn = mod.functions[wrapper]!;
    const caller = signature(wrapper);
    const callee = signature(entry);
    if (!caller || !callee || fn.locals.length) continue;
    const replacement = inlinePredicate(fn, caller, mod.functions[entry]!, callee, entry, target);
    if (!replacement) continue;
    mod.functions[wrapper] = replacement;
    direct.delete(wrapper);
    inlined.set(wrapper, entry);
  }
  return inlined;
}

// Inline only a tail hit returning an unboxed bit. Preserve the receiver
// check, closure cast and dynamic miss. Additional wrapper locals are fresh
// on every invocation, so no loop reset or rewriting of returns is needed.
function inlinePredicate(
  wrapper: WasmFunction<NeutralInstr>,
  caller: FuncTypeDef,
  method: WasmFunction<NeutralInstr>,
  callee: FuncTypeDef,
  entry: number,
  target: Target,
): WasmFunction<NeutralInstr> | undefined {
  const block = wrapper.body[0];
  if (
    block?.op !== "block" ||
    caller.results.length !== 1 ||
    caller.results[0]?.kind !== "i32" ||
    callee.results.length !== 1 ||
    callee.results[0]?.kind !== "i32" ||
    block.body.at(-1)?.op !== "return" ||
    target(block.body.at(-2)) !== entry ||
    method.locals.length > 16 ||
    (method.body.at(-1)?.op !== "unreachable" && method.body.at(-1)?.op !== "return")
  )
    return;
  // The self argument must be unused. Evaluate its original checked cast
  // regardless. Every other argument (including the layout) must be a
  // simple, read-only local. No operand, call or mutation is reordered.
  const n = callee.params.length,
    m = caller.params.length;
  const args = block.body.slice(12, -2);
  const cast = block.body[11];
  if (!local(block.body[10], 1) || cast?.op !== "object.as" || cast.nullable || args.length !== n - 1) return;
  const map = [-1];
  for (const arg of args) {
    if (arg.op !== "local.get" || arg.index >= m) return;
    map.push(arg.index);
  }
  // A shared arm is encoded at every use. Bound the number of emitted
  // instructions, even for an exponentially shared graph.
  const pending = [method.body];
  let budget = 80;
  while (pending.length) {
    for (const op of pending.pop()!) {
      if (
        --budget < 0 ||
        "depth" in op ||
        op.op === "br_table" ||
        op.op === "try_table" ||
        isTailCall(op) ||
        op.op === "loop"
      )
        return;
      if (isLocalAccess(op) && (op.index === 0 || (op.index < n && op.op !== "local.get"))) return;
      walkChildren(op, (child) => pending.push(child));
    }
  }
  const hit = remapReceiverLocals(method.body, (l) => (l < n ? map[l]! : m + l - n));
  const body: NeutralInstr[] = [...block.body.slice(0, 12), { op: "drop" }, ...hit];
  return { ...wrapper, locals: method.locals, body: [{ ...block, body }, ...wrapper.body.slice(1)] };
}
