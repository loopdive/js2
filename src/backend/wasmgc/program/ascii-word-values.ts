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
import { BUILTIN_GUARDED_FLAG } from "../../../runtime/wasmgc/values/builtin-function-layouts.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  NATIVE_STR_FIELD_LEN,
  NATIVE_STR_FIELD_OFF,
  NATIVE_STR_FIELD_DATA,
  flatStringField,
} from "../../../runtime/wasmgc/values/string-layouts.js";
import { ordinaryOwnerBefore } from "./own-layout-read.js";
import { oneBlockDeeper } from "../../../wasm/model/branch-targets.js";
import {
  rewriteChildren,
  walkInstructionDag,
  walkInstructionMultiplicity,
} from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import { callersOf, holdersOf } from "../../../wasm/physical/code-columns.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { scannerEffects } from "./ascii-dispatch-parent.js";
import { canonicalTypes } from "./canonical-gc-types.js";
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

/** Both ends of the private scanner call use the same fields, even on an unproved edge. */
function wordSlots({ flat, position }: Transport, view?: { units: NullableRef }) {
  return view ? [view.units, i32, position, i32, i32] : [flat, i32, position];
}

function absentValues(slots: ReturnType<typeof wordSlots>) {
  return slots.map((type) => (type.kind === "i32" ? n(0) : nil(type)));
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
  let hits = 0;
  walkInstructionMultiplicity([ops], (op) => {
    if (matches(op)) hits++;
  });
  return hits === 1;
}

/** Recognize the pure, seeded String.prototype check after projection.
 * A local name alone cannot authorize bypassing the property or parent test. */
function stringGuard(fn: WasmFunction<NeutralInstr>, sig: FuncTypeDef, slots: NativeReceiverSlots) {
  const block = fn.body[0];
  const saved = frameLocal(fn, sig, "originalStringMethods");
  if (block?.op !== "block" || saved?.type.kind !== "i32") return;
  const writes = (op: NeutralInstr) => (op.op === "local.set" || op.op === "local.tee") && op.index === saved.index;
  const at = block.body.findIndex(writes) - 4;
  if (at < 0 || !uniqueCall(fn.body, writes)) return;
  const [state, ready, test, check, store] = block.body.slice(at, at + 5);
  if (
    state?.op !== "global.get" ||
    state.index !== slots.state ||
    ready?.op !== "i32.const" ||
    ready.value !== BUILTIN_REALM_INITIALIZED ||
    test?.op !== "i32.eq" ||
    check?.op !== "if" ||
    check.blockType.kind !== "val" ||
    check.blockType.type.kind !== "i32" ||
    check.else?.length !== 1 ||
    check.else[0]?.op !== "i32.const" ||
    check.else[0].value !== 0 ||
    store?.op !== "local.set"
  )
    return;
  const [base, cast, flags, mask, and, zero, bit, again, cast2, link, parent, cast3, same, both] = check.then;
  if (
    check.then.length !== 14 ||
    base?.op !== "global.get" ||
    again?.op !== "global.get" ||
    again.index !== base.index ||
    parent?.op !== "global.get" ||
    ![cast, cast2, cast3].every((op) => op?.op === "object.as" && op.type === slots.object && !op.nullable) ||
    flags?.op !== "record.get" ||
    flags.type !== slots.object ||
    flags.field !== OBJECT_FIELD.flags ||
    mask?.op !== "i32.const" ||
    mask.value !== BUILTIN_GUARDED_FLAG ||
    and?.op !== "i32.and" ||
    zero?.op !== "i32.eqz" ||
    bit?.op !== "i32.eqz" ||
    link?.op !== "record.get" ||
    link.type !== slots.object ||
    link.field !== OBJECT_FIELD.proto ||
    same?.op !== "object.same" ||
    both?.op !== "i32.and"
  )
    return;
  return { at, index: saved.index, base: base.index, parent: parent.index };
}

interface DispatchView {
  units: NullableRef;
  data: number;
  offset: number;
  length: number;
  body: NeutralInstr[];
}

/** Forward only the exact immutable fields read from the same flat reference.
 * Preserve the checked length at the original read. On a cold flatten, capture
 * the resulting length immediately before the existing non-null field reads. */
function dispatchView(
  fn: WasmFunction<NeutralInstr>,
  sig: FuncTypeDef,
  flat: NullableRef,
  units: NullableRef,
): DispatchView | undefined {
  const block = fn.body[0];
  const input = frameLocal(fn, sig, "flatString");
  if (block?.op !== "block" || !input) return;
  const ops = block.body;
  const reads = (op: NeutralInstr | undefined, field: number) =>
    op?.op === "record.get" && op.type === flat.typeIdx && op.field === field;
  const at = ops.findIndex((op, i) => local(op, input.index) && reads(ops[i + 1], NATIVE_STR_FIELD_DATA));
  const data = ops[at + 2],
    offset = ops[at + 5];
  if (
    at < 0 ||
    data?.op !== "local.set" ||
    !local(ops[at + 3], input.index) ||
    !reads(ops[at + 4], NATIVE_STR_FIELD_OFF) ||
    offset?.op !== "local.set"
  )
    return;
  const backing = fn.locals[data.index - sig.params.length]?.type;
  if (
    backing?.kind !== "ref_null" ||
    backing.typeIdx !== units.typeIdx ||
    fn.locals[offset.index - sig.params.length]?.type.kind !== "i32" ||
    input.index === data.index
  )
    return;
  const writes = (op: NeutralInstr, index: number) =>
    (op.op === "local.tee" || op.op === "local.set") && op.index === index;
  let changed = false;
  walkInstructionDag(ops.slice(at + 6), (op) => {
    if (writes(op, input.index) || writes(op, data.index) || writes(op, offset.index)) changed = true;
  });
  if (changed) return;
  const length = sig.params.length + fn.locals.length;
  const maybeFlatten = ops[at - 1];
  const cold =
    maybeFlatten?.op === "if" &&
    maybeFlatten.blockType.kind === "empty" &&
    !maybeFlatten.else?.length &&
    maybeFlatten.then.length === 4 &&
    maybeFlatten.then[2]?.op === "call" &&
    maybeFlatten.then[3]?.op === "local.set" &&
    maybeFlatten.then[3].index === input.index
      ? maybeFlatten
      : undefined;
  // A local write can be shared by multiple incoming instruction paths. Check
  // its successor in every containing array before consuming that proof.
  let found = false;
  const cache = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  const capture = (body: NeutralInstr[]): NeutralInstr[] => {
    const saved = cache.get(body);
    if (saved) return saved;
    const next: NeutralInstr[] = [];
    cache.set(body, next);
    for (let i = 0; i < body.length; i++) {
      const op = body[i]!;
      if (body === ops && i === at - 1 && cold) {
        if (cold.then[0]?.op !== "local.get" || cold.then[1]?.op !== "object.non_null") changed = true;
        next.push({
          ...cold,
          then: [...cold.then, ...flatStringField(input.index, flat.typeIdx, NATIVE_STR_FIELD_LEN), set(length)],
        });
        continue;
      }
      next.push(rewriteChildren(op, capture));
      if (!writes(op, input.index)) continue;
      if (op.op !== "local.tee" || !reads(body[i + 1], NATIVE_STR_FIELD_LEN)) {
        changed = true;
        continue;
      }
      next.push(body[++i]!, tee(length));
      found = true;
    }
    return next;
  };
  const body = capture(ops);
  if (!found || changed) return;
  return { units, data: data.index, offset: offset.index, length, body };
}

/** Leave other returns (such as punctuation) without a word proof. The final
 * dispatch return follows the native writes, so the cursor is already visible. */
function dispatchValues(
  fn: WasmFunction<NeutralInstr>,
  sig: FuncTypeDef,
  { flat, position }: Transport,
  witness?: number,
  view?: DispatchView,
) {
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
  const noProof = absentValues(wordSlots({ flat, position }, view));
  // A modified String prototype can still pass a separate charCodeAt
  // check. Withhold the carrier then, since slice was not proved.
  const carrier = view?.units ?? flat;
  const value = get(view?.data ?? input.index);
  const source: NeutralInstr[] =
    witness === undefined
      ? [value]
      : [
          get(witness),
          {
            op: "if",
            blockType: { kind: "val", type: carrier },
            then: [value],
            else: [nil(carrier)],
          },
        ];
  return [
    {
      ...whole,
      body: [
        ...memoRewrite((view?.body ?? whole.body).slice(0, -1), (op) =>
          op.op === "return" ? [...noProof, op] : undefined,
        ),
        ...source,
        get(cursor.index),
        get(descriptor.index),
        ...(view ? [get(view.offset), get(view.length)] : []),
        { op: "return" } as const,
      ],
    },
    miss,
    ...noProof,
  ];
}

/** The exact ordinary receiver and initialized realm prefix used by native
 * scanners. The first 14 instructions touch only these two scratch locals. */
function scannerOwnerPrefix(ops: NeutralInstr[], slots: NativeReceiverSlots) {
  const [state, ready, ne, realmExit, arg] = ops;
  if (
    state?.op !== "global.get" ||
    state.index !== slots.state ||
    ready?.op !== "i32.const" ||
    ready.value !== BUILTIN_REALM_INITIALIZED ||
    ne?.op !== "i32.ne" ||
    realmExit?.op !== "br_if" ||
    realmExit.depth !== 0 ||
    !local(arg, 0)
  )
    return;
  const prefix = ordinaryOwnerBefore(ops, 14, slots.object);
  if (!prefix || prefix.miss.depth !== 0 || prefix.reject.depth !== 0 || prefix.raw.index === prefix.save.index) return;
  return {
    end: 14,
    raw: prefix.raw,
    receiver: prefix.save,
    objectCast: prefix.cast,
  };
}

interface WordView {
  readonly units: NullableRef;
  readonly offset: number;
  readonly data: number;
}

/** Only decompose the immutable view if the word entry consumes exactly its two
 * fields at the flatten site. Any other use needs the original flat reference. */
function viewFields(fn: WasmFunction<NeutralInstr>, sig: FuncTypeDef, flat: NullableRef, type: number) {
  const block = fn.body[0];
  const code = frameLocal(fn, sig, "codeUnits");
  const off = frameLocal(fn, sig, "offset");
  const input = frameLocal(fn, sig, "flatString");
  if (
    block?.op !== "block" ||
    !input ||
    code?.type.kind !== "ref_null" ||
    code.type.typeIdx !== type ||
    off?.type.kind !== "i32"
  )
    return;
  const ops = block.body;
  const at = ops.findIndex((op) => op.op === "local.set" && op.index === input.index);
  if (at < 0) return;
  const load = (i: number, field: number, target: number) => {
    const read = ops[i + 1],
      save = ops[i + 2];
    return (
      local(ops[i], input.index) &&
      read?.op === "record.get" &&
      read.type === flat.typeIdx &&
      read.field === field &&
      save?.op === "local.set" &&
      save.index === target
    );
  };
  if (!load(at + 1, NATIVE_STR_FIELD_DATA, code.index) || !load(at + 4, NATIVE_STR_FIELD_OFF, off.index)) return;
  let accesses = 0;
  walkInstructionMultiplicity([fn.body], (op) => {
    if ((op.op === "local.get" || op.op === "local.set" || op.op === "local.tee") && op.index === input.index)
      accesses++;
  });
  if (accesses !== 3) return;
  return { units: code.type, offset: off.index, data: code.index, at };
}

function leafValues(
  fn: WasmFunction<NeutralInstr>,
  sig: FuncTypeDef,
  transport: Transport,
  view: (WordView & { at: number }) | undefined,
  firstUnitAccepted: boolean,
  slots: NativeReceiverSlots | undefined,
  stringCheck?: number,
): WasmFunction<NeutralInstr> | undefined {
  const { flat } = transport;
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
  if (flatten < 0 || (view && flatten + 3 !== view.at)) return;
  // The trusted leaf's original hit arm contains only native probes. Its exit
  // is the unchanged source body, after this private helper declines.
  let supported = true;
  walkInstructionDag(original, (op) => {
    if (op.op === "br_table" || op.op === "try_table") supported = false;
  });
  if (!supported) return;
  const width = wordSlots(transport, view).length;
  const accepted = sig.params.length + width + fn.locals.length;
  const next = remapReceiverLocals(prefix, (index) => (index >= sig.params.length ? index + width : index));
  const old = next[guard];
  if (old?.op !== "if") return;
  const remap = (index: number) => index + width;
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
        then: oneBlockDeeper(old.then),
        else: [
          // Both live reads are already checked at dispatch. This descriptor
          // remains the writable destination for the word leaf's position store.
          get(forwardedPosition),
          set(remap(position.index)),
          ...(view
            ? [n(1), set(accepted), get(forwardedInput + 4)]
            : [
                get(forwardedInput),
                tee(remap(localFlat.index)),
                {
                  op: "record.get" as const,
                  type: flat.typeIdx,
                  field: NATIVE_STR_FIELD_LEN,
                },
              ]),
          set(remap(length.index)),
          get(forwardedCursor),
          tee(remap(start.index)),
          // Dispatch read the unit at cursor < length <= signed i31 max.
          // Keep the slice start and the published position unchanged.
          ...(firstUnitAccepted ? [n(1), { op: "i32.add" } as const] : []),
          set(remap(cursor.index)),
        ],
      },
    ],
  };
  // A non-null argument alone is insufficient. A method lookup on the way
  // here can run user code and clear the dispatch proof.
  const unproved: NeutralInstr[] = view ? [get(accepted), { op: "i32.eqz" }] : [get(remap(localFlat.index)), isNull];
  if (view) {
    next.splice(flatten, 10, get(accepted), {
      op: "if",
      blockType: empty,
      then: [get(forwardedInput), set(remap(view.data)), get(forwardedInput + 3), set(remap(view.offset))],
      else: next.slice(flatten, flatten + 10),
    });
  } else next.splice(flatten, 4, ...unproved, ifEmpty(next.slice(flatten, flatten + 4)));
  if (stringCheck !== undefined && stringCheck > guard && stringCheck + 4 < flatten) {
    // Only the live method proof can install the forwarded flat string.
    // A getter or a binding miss clears the proof at either bridge. No
    // other path may populate this local before the native flatten call.
    let assigned = false;
    walkInstructionDag(prefix.slice(0, stringCheck), (op) => {
      if ((op.op === "local.set" || op.op === "local.tee") && op.index === localFlat.index) assigned = true;
    });
    if (!assigned)
      next.splice(stringCheck, 4, ...unproved, {
        op: "if",
        blockType: { kind: "val", type: i32 },
        then: next.slice(stringCheck, stringCheck + 4),
        else: [n(1)],
      });
  }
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
        else: oneBlockDeeper(next.slice(0, owner.end)),
      },
    );
  }
  return {
    ...fn,
    body: [{ ...whole, body: next }, ...tail],
    locals: view ? [...fn.locals, { name: "wordViewAccepted", type: i32 }] : fn.locals,
  };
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
    const type = def?.kind === "sub" ? def.type : def;
    return type?.kind === "func" ? type : undefined;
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
  // Only these anchors pass a non-null input. A shared leaf must be safe
  // for every supplying dispatch, even if their word bitmaps differ.
  const firstUnitAccepted = anchors.every(({ site, dispatch }) => site.firstUnitFrom === dispatch);
  const leafGuard = receiverSlots && stringGuard(leafFn, leafSig, receiverSlots);
  // The method proof bridges the two calls. Check the word prefix as
  // well, so inserting a setter or callback there cannot silently reuse
  // the dispatch's earlier check. Check the original slow arm too.
  const root = leafFn.body[0];
  const effects =
    leafGuard && receiverSlots && root?.op === "block"
      ? scannerEffects(
          mod,
          receiverSlots,
          root.body.slice(0, leafGuard.at),
          canonicalTypes(mod.types, new Map(), { id: 0 }),
        )
      : undefined;
  const witnessed = new Map<number, number>();
  const shared =
    leafGuard &&
    effects &&
    !effects.globals.has(leafGuard.base) &&
    !effects.globals.has(leafGuard.parent) &&
    anchors.every(({ dispatch, site }) => {
      const realm = site.realm;
      if (
        !realm ||
        realm.dispatch !== dispatch ||
        realm.writes.has(leafGuard.base) ||
        realm.writes.has(leafGuard.parent)
      )
        return false;
      const source = stringGuard(mod.functions[dispatch]!, signature(dispatch)!, receiverSlots!);
      if (!source || source.base !== leafGuard.base || source.parent !== leafGuard.parent) return false;
      witnessed.set(dispatch, source.index);
      return true;
    });
  const flatDef = table[flat.typeIdx]?.definition;
  const shape = flatDef?.kind === "sub" ? flatDef.type : flatDef;
  const fields = shape?.kind === "struct" && shape.role === "flat-string" ? shape.fields : undefined;
  const dataType = fields?.[NATIVE_STR_FIELD_DATA]?.type;
  let view =
    fields &&
    dataType?.kind === "ref_null" &&
    fields[NATIVE_STR_FIELD_LEN]?.type.kind === "i32" &&
    fields[NATIVE_STR_FIELD_OFF]?.type.kind === "i32" &&
    fields.slice(0, 3).every((field) => field.mutable === false)
      ? viewFields(leafFn, leafSig, flat, dataType.typeIdx)
      : undefined;
  const projections = new Map<number, DispatchView>();
  if (view) {
    for (const id of dispatchBodies.keys()) {
      const projection = dispatchView(mod.functions[id]!, signature(id)!, flat, view.units);
      if (!projection) {
        view = undefined;
        break;
      }
      projections.set(id, projection);
    }
  }
  if (shared || view) {
    for (const id of dispatchBodies.keys()) {
      const body = dispatchValues(
        mod.functions[id]!,
        signature(id)!,
        transport,
        shared ? witnessed.get(id) : undefined,
        view ? projections.get(id) : undefined,
      );
      if (!body) return mod;
      dispatchBodies.set(id, body);
    }
  }
  const word = leafValues(
    leafFn,
    leafSig,
    transport,
    view,
    firstUnitAccepted,
    receiverSlots,
    shared ? leafGuard?.at : undefined,
  );
  if (!word) return mod;

  const links = new Map<number, number>();
  const entries = new Set<number>();
  const callers = new Map<number, Anchor>();
  for (const a of anchors) {
    if (callers.has(a.site.caller) || new Set(a.site.chain).size !== a.site.chain.length) return mod;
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
  if (mod.startFuncIdx !== undefined && entries.has(physicalFunctionIndex(mod, mod.startFuncIdx))) return mod;
  for (const exp of mod.exports)
    if (exp.desc.kind === "func" && entries.has(physicalFunctionIndex(mod, exp.desc.index))) return mod;
  for (const h of mod.declaredFuncRefs) if (entries.has(physicalFunctionIndex(mod, h))) return mod;
  for (const element of mod.elements)
    for (const h of element.funcIndices) if (entries.has(physicalFunctionIndex(mod, h))) return mod;
  const holdsEntry = holdersOf(mod, entries);
  if (mod.functions.some((fn) => holdsEntry(fn.body)) || mod.globals.some((g) => holdsEntry(g.init))) return mod;
  for (const [from, to] of links) if (!uniqueCall(mod.functions[from]!.body, (op) => target(op) === to)) return mod;

  // Dispatch bodies are cloned separately, outside the call-site rewrite.
  // Never leave an old-arity call in a clone or let it supply its own proof.
  const callsEntry = callersOf(mod, entries);
  for (const index of dispatchBodies.keys())
    if (entries.has(index) || callers.has(index) || callsEntry(mod.functions[index]!.body)) return mod;

  const types = [...mod.types];
  const addType = (sig: FuncTypeDef) => table.length + types.push(sig) - mod.types.length - 1;
  const functions = [...mod.functions];
  const dispatchTargets = new Map<number, number>();
  const slots = wordSlots(transport, view);
  for (const [index, body] of dispatchBodies) {
    const fn = functions[index]!,
      sig = signature(index)!;
    const privateEntry =
      functions.push({
        ...fn,
        name: fn.name + "__word_values",
        locals: view ? [...fn.locals, { name: "wordViewLength", type: i32 }] : fn.locals,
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
  const nullArgs = absentValues(slots);
  for (const [index, fn] of mod.functions.entries()) {
    if (dispatchTargets.has(index)) continue;
    const caller = callers.get(index);
    const extended = entries.has(index);
    if (!caller && !extended && !callsEntry(fn.body)) continue;
    const sig = signature(index);
    if (!sig) return mod;
    const data = caller ? sig.params.length + fn.locals.length : sig.params.length;
    const passed: NeutralInstr[] = slots.map((_, i) => get(data + i));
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
            { name: "wordInput", type: view?.units ?? flat },
            { name: "wordCursor", type: i32 },
            { name: "wordPosition", type: position },
            ...(view
              ? [
                  { name: "wordOffset", type: i32 },
                  { name: "wordLength", type: i32 },
                ]
              : []),
          ]
        : index === leaf
          ? word.locals
          : fn.locals,
      body: next,
    };
  }
  return { ...mod, functions, types };
}
