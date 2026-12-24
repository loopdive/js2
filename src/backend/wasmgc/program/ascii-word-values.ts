// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ASCII_WORD_ENTRY_METHOD_PROOF } from "../../../shared/contracts/ascii-word-entry.js";
import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { NATIVE_STR_FIELD_LEN } from "../../../runtime/wasmgc/values/string-layouts.js";
import { rewriteChildren, walkChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import type { AsciiWordValueSite } from "./ascii-word-proofs.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";
import { remapReceiverLocals } from "./receiver-arguments.js";

const i32 = { kind: "i32" } as const;
const isNull: NeutralInstr = { op: "object.is_null" };
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const empty = { kind: "empty" } as const;
const local = (op: NeutralInstr | undefined, index: number) => op?.op === "local.get" && op.index === index;
const frameLocal = (fn: WasmFunction<NeutralInstr>, sig: FuncTypeDef, name: string) => {
  const index = fn.locals.findIndex((entry) => entry.name === name);
  return index < 0 ? undefined : { index: index + sig.params.length, type: fn.locals[index]!.type };
};
type NullableRef = Extract<ValType, { kind: "ref_null" }>;
const nil = (type: NullableRef): NeutralInstr => ({ op: "object.null", type: type.typeIdx });

interface Transport {
  readonly flat: NullableRef;
  readonly position: NullableRef;
}

function memoRewrite(ops: NeutralInstr[], replace: (op: NeutralInstr) => NeutralInstr[] | undefined): NeutralInstr[] {
  const cache = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  function visit(body: NeutralInstr[]): NeutralInstr[] {
    const found = cache.get(body);
    if (found) return found;
    const next: NeutralInstr[] = [];
    cache.set(body, next);
    for (const op of body) next.push(...(replace(op) ?? [rewriteChildren(op, visit)]));
    return next;
  }
  return visit(ops);
}

/** Count shared instruction arrays per incoming edge, capping at multiple. */
function uniqueCall(ops: NeutralInstr[], matches: (op: NeutralInstr) => boolean): boolean {
  const memo = new WeakMap<NeutralInstr[], number>();
  function count(buf: NeutralInstr[]): number {
    const known = memo.get(buf);
    if (known !== undefined) return known;
    let hits = 0;
    for (const op of buf) {
      if (matches(op)) hits++;
      walkChildren(op, (child) => {
        hits += count(child);
      });
      if (hits > 1) break;
    }
    const bounded = Math.min(hits, 2);
    memo.set(buf, bounded);
    return bounded;
  }
  return count(ops) === 1;
}

/** Leave other returns (such as punctuation) without a word proof. The final
 * dispatch return follows the native writes, so the cursor is already visible. */
function dispatchValues(fn: WasmFunction<NeutralInstr>, sig: FuncTypeDef, { flat, position }: Transport) {
  const input = frameLocal(fn, sig, "flatString");
  const cursor = frameLocal(fn, sig, "cursor");
  const descriptor = frameLocal(fn, sig, "positionDescriptor");
  const [whole, miss] = fn.body;
  if (
    input?.type.kind !== "ref_null" ||
    input.type.typeIdx !== flat.typeIdx ||
    cursor?.type.kind !== "i32" ||
    descriptor?.type.kind !== "ref_null" ||
    descriptor.type.typeIdx !== position.typeIdx ||
    sig.results.length !== 1 ||
    sig.results[0]?.kind !== "i32" ||
    fn.body.length !== 2 ||
    whole?.op !== "block" ||
    whole.blockType.kind !== "empty" ||
    whole.body.at(-1)?.op !== "return" ||
    miss?.op !== "i32.const" ||
    miss.value !== -1
  )
    return;
  const noProof = [nil(flat), n(0), nil(position)];
  return [
    {
      ...whole,
      body: [
        ...memoRewrite(whole.body.slice(0, -1), (op) => (op.op === "return" ? [...noProof, op] : undefined)),
        get(input.index),
        get(cursor.index),
        get(descriptor.index),
        { op: "return" } as const,
      ],
    },
    miss,
    ...noProof,
  ];
}

/** Add one enclosing if without redirecting the native helper's prior miss
 * branches. Internal structured branches retain their old depths. */
/** The exact ordinary receiver and initialized realm prefix used by native
 * scanners. The first 14 instructions touch only these two scratch locals. */
function scannerOwnerPrefix(ops: NeutralInstr[], slots: NativeReceiverSlots) {
  const [
    state,
    ready,
    ne,
    realmExit,
    arg,
    raw,
    objectTest,
    inverse,
    typeExit,
    reload,
    objectCast,
    receiver,
    flags,
    flagsExit,
  ] = ops;
  if (
    state?.op !== "global.get" ||
    state.index !== slots.state ||
    ready?.op !== "i32.const" ||
    ready.value !== BUILTIN_REALM_INITIALIZED ||
    ne?.op !== "i32.ne" ||
    ![realmExit, typeExit, flagsExit].every((op) => op?.op === "br_if" && op.depth === 0) ||
    !local(arg, 0) ||
    raw?.op !== "local.tee" ||
    objectTest?.op !== "object.is" ||
    objectTest.type !== slots.object ||
    inverse?.op !== "i32.eqz" ||
    !local(reload, raw.index) ||
    objectCast?.op !== "object.as" ||
    objectCast.nullable ||
    objectCast.type !== slots.object ||
    receiver?.op !== "local.tee" ||
    flags?.op !== "record.get" ||
    flags.type !== slots.object ||
    flags.field !== OBJECT_FIELD.flags ||
    raw.index === receiver.index
  )
    return;
  return { end: 14, raw, receiver, objectCast };
}

function rebase(buf: NeutralInstr[], nesting = 0): NeutralInstr[] {
  return buf.map((op): NeutralInstr => {
    if ((op.op === "br" || op.op === "br_if") && op.depth >= nesting) return { ...op, depth: op.depth + 1 };
    return rewriteChildren(op, (body) => rebase(body, nesting + 1));
  });
}

function leafValues(
  fn: WasmFunction<NeutralInstr>,
  sig: FuncTypeDef,
  { flat }: Transport,
  slots: NativeReceiverSlots | undefined,
): WasmFunction<NeutralInstr> | undefined {
  const [whole, ...tail] = fn.body;
  if (whole?.op !== "block" || whole.blockType.kind !== "empty") return;
  const input = frameLocal(fn, sig, "inputString"),
    localFlat = frameLocal(fn, sig, "flatString"),
    position = frameLocal(fn, sig, "positionDescriptor"),
    cursor = frameLocal(fn, sig, "cursor"),
    start = frameLocal(fn, sig, "start"),
    length = frameLocal(fn, sig, "length");
  if (
    !input ||
    !position ||
    !cursor ||
    !start ||
    !length ||
    position.type.kind !== "ref_null" ||
    localFlat?.type.kind !== "ref_null" ||
    localFlat.type.typeIdx !== flat.typeIdx
  )
    return;
  const prefix = whole.body;
  const guard = prefix.findIndex((op, at) => op.op === "if" && local(prefix[at - 1], ASCII_WORD_ENTRY_METHOD_PROOF));
  const checked = prefix[guard];
  if (guard < 0 || checked?.op !== "if" || checked.blockType.kind !== "empty") return;
  const original = checked.then;
  const entryType = position.type.typeIdx;
  const at = original.findIndex((op, index) => {
    const next = original[index + 1];
    return (
      local(op, position.index) &&
      next?.op === "record.get" &&
      next.type === entryType &&
      next.field === PROP_ENTRY_FIELD.value
    );
  });
  const positionSave = original[at - 3],
    positionNull = original[at - 2],
    positionMiss = original[at - 1];
  if (
    at < 3 ||
    positionSave?.op !== "local.tee" ||
    positionSave.index !== position.index ||
    positionNull?.op !== "object.is_null" ||
    positionMiss?.op !== "br_if" ||
    positionMiss.depth !== 1
  )
    return;
  const flatten = prefix.findIndex((op, index) => {
    const save = prefix[index + 3];
    return (
      index > guard &&
      local(op, input.index) &&
      prefix[index + 1]?.op === "object.non_null" &&
      prefix[index + 2]?.op === "call" &&
      save?.op === "local.set" &&
      save.index === localFlat.index
    );
  });
  if (flatten < 0) return;
  // The trusted leaf's original hit arm contains only native probes. Its exit
  // is the unchanged source body, after this private helper declines.
  let supported = true;
  walkInstructionDag(original, (op) => {
    if (op.op === "br_table" || op.op === "try_table") supported = false;
  });
  if (!supported) return;
  const next = remapReceiverLocals(prefix, (index) => (index >= sig.params.length ? index + 3 : index));
  const old = next[guard];
  if (old?.op !== "if") return;
  const remap = (index: number) => index + 3;
  const forwardedInput = sig.params.length,
    forwardedCursor = forwardedInput + 1,
    forwardedPosition = forwardedCursor + 1;
  next[guard] = {
    ...old,
    then: [
      get(forwardedInput),
      isNull,
      {
        op: "if",
        blockType: empty,
        then: rebase(old.then),
        else: [
          // Both live reads are already checked at dispatch. This descriptor
          // remains the writable destination for the word leaf's position store.
          get(forwardedPosition),
          set(remap(position.index)),
          get(forwardedInput),
          tee(remap(localFlat.index)),
          { op: "record.get", type: flat.typeIdx, field: NATIVE_STR_FIELD_LEN },
          set(remap(length.index)),
          get(forwardedCursor),
          tee(remap(start.index)),
          set(remap(cursor.index)),
        ],
      },
    ],
  };
  next.splice(flatten, 4, get(remap(localFlat.index)), isNull, ifEmpty(next.slice(flatten, flatten + 4)));
  const owner = slots && scannerOwnerPrefix(prefix, slots);
  if (owner && owner.end < guard && owner.raw.index >= sig.params.length && owner.receiver.index >= sig.params.length) {
    // Both links authenticate the same receiver and pass the method proof
    // only through live data resolutions, without invoking JavaScript.
    // A dispatch flat string therefore also witnesses its ready realm and
    // ordinary receiver, regardless of which dispatch entry produced it.
    next.splice(
      0,
      owner.end,
      get(ASCII_WORD_ENTRY_METHOD_PROOF),
      get(forwardedInput),
      isNull,
      { op: "i32.eqz" },
      { op: "i32.and" },
      {
        op: "if",
        blockType: empty,
        then: [get(0), tee(remap(owner.raw.index)), owner.objectCast, set(remap(owner.receiver.index))],
        else: rebase(next.slice(0, owner.end)),
      },
    );
  }
  return { ...fn, body: [{ ...whole, body: next }, ...tail] };
}

interface Anchor {
  readonly site: AsciiWordValueSite;
  readonly at: number;
  readonly dispatch: number;
}

/** Carry values only along the previously verified word calls. Existing direct
 * callers get null, and an effectful method resolution clears the proof before
 * the native leaf has any opportunity to use the incoming values. */
export function forwardAsciiWordValues<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  sites: readonly AsciiWordValueSite[] | undefined,
  dispatches: readonly (number | undefined)[],
  receiverSlots?: NativeReceiverSlots,
): M {
  if (!sites?.length || mod.imports.length) return mod;
  const table = indexPhysicalTypes(mod.types).entries;
  const signature = (index: number) => {
    const def = table[mod.functions[index]?.typeIdx ?? -1]?.definition;
    return def?.kind === "func" ? def : undefined;
  };
  const target = (op: NeutralInstr) =>
    op.op === "call" || op.op === "return_call" ? physicalFunctionIndex(mod, op.funcIdx) : undefined;
  const anchors: Anchor[] = [];
  const dispatchBodies = new Map<number, NeutralInstr[]>();
  const leaf = sites[0]!.chain.at(-1)!;
  const leafFn = mod.functions[leaf],
    leafSig = signature(leaf);
  if (!leafFn || !leafSig) return mod;
  const flat = frameLocal(leafFn, leafSig, "flatString")?.type;
  const position = frameLocal(leafFn, leafSig, "positionDescriptor")?.type;
  if (flat?.kind !== "ref_null" || position?.kind !== "ref_null") return mod;
  const transport: Transport = { flat, position };
  const word = leafValues(leafFn, leafSig, transport, receiverSlots);
  if (!word) return mod;
  for (const site of sites) {
    if (site.chain.at(-1) !== leaf) continue;
    const caller = mod.functions[site.caller];
    if (!caller || !signature(site.caller)) continue;
    const at = caller.body.findIndex((op) => dispatches.includes(target(op)) && target(op) !== undefined);
    if (at < 0) continue;
    const dispatch = target(caller.body[at]!);
    const save = caller.body[at + 1];
    const branch = caller.body[at + 5];
    if (
      dispatch === undefined ||
      save?.op !== "local.set" ||
      !local(caller.body[at + 2], save.index) ||
      branch?.op !== "if"
    )
      continue;
    const callsWord = (op: NeutralInstr) => target(op) === site.chain[0];
    if (!uniqueCall(branch.then, callsWord) || !uniqueCall(caller.body, callsWord)) continue;
    const sig = signature(dispatch);
    const values = sig && (dispatchBodies.get(dispatch) ?? dispatchValues(mod.functions[dispatch]!, sig, transport));
    if (!values) continue;
    anchors.push({ site, at, dispatch });
    dispatchBodies.set(dispatch, values);
  }
  if (!anchors.length) return mod;

  const links = new Map<number, number>();
  const entries = new Set<number>();
  const callers = new Map<number, Anchor>();
  for (const a of anchors) {
    if (callers.has(a.site.caller)) return mod;
    callers.set(a.site.caller, a);
    for (const [i, id] of a.site.chain.entries()) {
      if (!signature(id) || mod.functions[id]!.exported) return mod;
      entries.add(id);
      const next = a.site.chain[i + 1];
      if (next === undefined) continue;
      if (links.has(id) && links.get(id) !== next) return mod;
      links.set(id, next);
    }
  }
  for (const owner of callers.keys()) if (entries.has(owner)) return mod;
  // These private entries may only be reached through direct calls that we can
  // extend. The old ABI remains available on their existing adapters.
  for (const exp of mod.exports) if (exp.desc.kind === "func" && entries.has(exp.desc.index)) return mod;
  for (const h of mod.declaredFuncRefs) if (entries.has(physicalFunctionIndex(mod, h))) return mod;
  for (const element of mod.elements)
    for (const h of element.funcIndices) if (entries.has(physicalFunctionIndex(mod, h))) return mod;
  let unsupported = false;
  for (const body of [...mod.functions.map((fn) => fn.body), ...mod.globals.map((g) => g.init)])
    walkInstructionDag(body, (op) => {
      if (op.op === "function.value" && entries.has(physicalFunctionIndex(mod, op.function))) unsupported = true;
    });
  if (unsupported) return mod;
  for (const [from, to] of links) if (!uniqueCall(mod.functions[from]!.body, (op) => target(op) === to)) return mod;

  const types = [...mod.types];
  const addType = (sig: FuncTypeDef) => table.length + types.push(sig) - mod.types.length - 1;
  const functions = [...mod.functions];
  const dispatchTargets = new Map<number, number>();
  const slots = [flat, i32, position];
  for (const [index, body] of dispatchBodies) {
    const fn = functions[index]!,
      sig = signature(index)!;
    const privateEntry =
      functions.push({
        ...fn,
        name: fn.name + "__word_values",
        exported: false,
        typeIdx: addType({ ...sig, results: [...sig.results, ...slots] }),
        body,
      }) - 1;
    dispatchTargets.set(index, privateEntry);
    functions[index] = {
      ...fn,
      locals: [],
      body: [...sig.params.map((_, i) => get(i)), call(privateEntry), ...slots.map(() => ({ op: "drop" as const }))],
    };
  }
  const nullArgs = [nil(flat), n(0), nil(position)];
  for (const [index, fn] of mod.functions.entries()) {
    if (dispatchTargets.has(index)) continue;
    const sig = signature(index);
    if (!sig) continue;
    const caller = callers.get(index);
    const extended = entries.has(index);
    const data = caller ? sig.params.length + fn.locals.length : sig.params.length;
    const passed = slots.map((_, i) => get(data + i));
    const original =
      index === leaf
        ? word.body
        : extended
          ? remapReceiverLocals(fn.body, (i) => (i >= sig.params.length ? i + slots.length : i))
          : fn.body;
    let changed = false;
    const next = memoRewrite(original, (op) => {
      const callee = target(op);
      if (callee === undefined || !entries.has(callee)) return;
      changed = true;
      return [...(caller?.site.chain[0] === callee || links.get(index) === callee ? passed : nullArgs), op];
    });
    if (caller) {
      const at = next.indexOf(fn.body[caller.at]!);
      next.splice(at, 1, call(dispatchTargets.get(caller.dispatch)!), ...slots.map((_, i) => set(data + i)).reverse());
    }
    if (!changed && !extended && !caller) continue;
    functions[index] = {
      ...fn,
      ...(extended && { typeIdx: addType({ ...sig, params: [...sig.params, ...slots] }) }),
      locals: caller
        ? [
            ...fn.locals,
            { name: "wordInput", type: flat },
            { name: "wordCursor", type: i32 },
            { name: "wordPosition", type: position },
          ]
        : fn.locals,
      body: next,
    };
  }
  return { ...mod, functions, types };
}
