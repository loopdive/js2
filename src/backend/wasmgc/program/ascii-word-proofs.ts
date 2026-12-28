// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  ASCII_TOKEN_REGION_BITMAP,
  ASCII_TOKEN_REGION_BITMAP_WORDS,
  ASCII_TOKEN_REGION_PARAMETERS,
  ASCII_TOKEN_REGION_PUNCTUATION,
  ASCII_TOKEN_REGION_WORD,
  type AsciiTokenRegionField,
  asciiTokenRegionOperand,
} from "../../../shared/contracts/ascii-token-region.js";
import {
  ASCII_WORD_ENTRY_BITMAP,
  ASCII_WORD_ENTRY_METHOD_PROOF,
  ASCII_WORD_ENTRY_METHODS_PROVED,
  ASCII_WORD_ENTRY_OPTIONS,
  ASCII_WORD_ENTRY_OPTIONS_PROVED,
  ASCII_WORD_ENTRY_VERSION,
  ASCII_WORD_ENTRY_PARAMETERS,
} from "../../../shared/contracts/ascii-word-entry.js";
import { PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { rewriteChildren, isLocalAccess, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { i32Const as n, localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";

export interface AsciiWordProofLayout {
  readonly dispatch: number;
  readonly dispatchWrites?: ReadonlySet<number>;
  readonly wordEntry: number;
  readonly propMap: number;
  readonly propEntry: number;
  readonly hashedString: number;
  readonly binder: number;
}

type Bridge = { entry: number; receiver: number; call: number };

/** This chain has the same receiver, input and cursor keys on both native sides. */
export interface AsciiWordValueSite {
  readonly caller: number;
  /** A returning dispatch with stable prototype links and object flags. */
  readonly realm?: { dispatch: number; writes: ReadonlySet<number> };
  readonly chain: readonly number[];
  /** The dispatch whose live word edge also certifies the first consumed unit. */
  readonly firstUnitFrom?: number;
}

const i32 = { kind: "i32" } as const;
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const local = (op: NeutralInstr | undefined) => (op?.op === "local.get" ? op.index : undefined);
const integer = (op: NeutralInstr | undefined) => (op?.op === "i32.const" ? op.value : undefined);
const atomic = (op: NeutralInstr) => op.op === "local.get" || op.op === "global.get" || op.op === "i32.const";
const guardedOperand = (op: NeutralInstr) =>
  op.op === "local.get" ||
  op.op === "i32.const" ||
  op.op === "object.null" ||
  op.op === "value.null" ||
  op.op === "function.null" ||
  (op.op === "object.as" && !op.nullable);

/** Called only after authenticating the leading native call and its ABI.
 * On a miss, the only touched local contains Wasm null, its default value. */
export function nullableSuccessPrefix(fn: WasmFunction<NeutralInstr>, sig: FuncTypeDef, nativeCall: number) {
  const operands = fn.body.slice(0, nativeCall);
  if (!operands.every((op) => atomic(op) && (op.op !== "local.get" || op.index < sig.params.length))) return;
  const [save, read, nil, invert, success] = fn.body.slice(nativeCall + 1, nativeCall + 6);
  if (
    save?.op !== "local.set" ||
    fn.locals[save.index - sig.params.length]?.type.kind !== "anyref" ||
    local(read) !== save.index ||
    nil?.op !== "object.is_null" ||
    invert?.op !== "i32.eqz" ||
    success?.op !== "if" ||
    success.blockType.kind !== "empty" ||
    success.else?.length ||
    success.then.length !== 2 ||
    local(success.then[0]) !== save.index ||
    success.then[1]?.op !== "return"
  )
    return;
  const tail = fn.body.slice(nativeCall + 6);
  if (tail.length < 24) return;
  return { head: fn.body.slice(0, nativeCall + 6), tail, saved: save.index };
}
type NullableSuccess = NonNullable<ReturnType<typeof nullableSuccessPrefix>>;

/** A route may include one unit that enters the word reader but needs its
 * general path. More exceptions would require a larger test on every word. */
function firstWordUnit(dispatch: readonly NeutralInstr[], leaf: readonly NeutralInstr[]) {
  let exception: number | undefined;
  let shared = false;
  for (let i = 0; i < ASCII_TOKEN_REGION_BITMAP_WORDS; i++) {
    const route = integer(dispatch[ASCII_TOKEN_REGION_BITMAP + i]);
    const consume = integer(leaf[ASCII_WORD_ENTRY_BITMAP + i]);
    if (route === undefined || consume === undefined) return;
    shared ||= (route & consume) !== 0;
    const excluded = route & ~consume;
    if (!excluded) continue;
    if (exception !== undefined || (excluded & (excluded - 1)) !== 0) return;
    exception = 32 * i + 31 - Math.clz32(excluded);
  }
  return shared ? { exception } : undefined;
}

/** The enclosing route has already tested result >= WORD and authenticated
 * the receiver and both bridges. Only live data hits carry the proof.
 * A binding on a miss may have invoked a getter. */
export function wordEdgeProof(
  dispatch: readonly NeutralInstr[],
  leaf: readonly NeutralInstr[],
  edge: { cached: number; result: number; methods: readonly [number, number] },
  literal: (op: NeutralInstr | undefined) => number | undefined,
  hash: (key: number) => number | undefined,
) {
  const keys = ["position", "input", "forward", "forwardSource", "reader", "readerSource"] as const;
  const key = (name: AsciiTokenRegionField) => literal(dispatch[asciiTokenRegionOperand(name)]);
  const same = (name: AsciiTokenRegionField, param: number) => {
    const id = key(name);
    return id !== undefined && id === literal(leaf[param]);
  };
  if (!keys.every((name, i) => same(name, i + 1))) return;
  const start = key("start"),
    position = key("position");
  if (start === undefined || position === undefined) return;
  const writes = [hash(start), hash(position)];
  if (writes.includes(undefined) || writes[0] === writes[1]) return;
  const unchanged = (id: number | undefined) => {
    const value = id === undefined ? undefined : hash(id);
    return value !== undefined && !writes.includes(value);
  };
  if (![key("input"), key("forward"), key("reader"), ...edge.methods].every(unchanged)) return;

  // Options may alias the receiver. Recheck them when either store could
  // have changed the value, without losing the independent cursor proof.
  const options =
    same("options", ASCII_WORD_ENTRY_OPTIONS) &&
    unchanged(key("options")) &&
    same("version", ASCII_WORD_ENTRY_VERSION) &&
    unchanged(key("version"));
  const firstUnit = firstWordUnit(dispatch, leaf);
  const body: NeutralInstr[] = [
    get(edge.cached),
    { op: "object.is_null" },
    { op: "i32.eqz" },
    get(edge.result),
    n(ASCII_TOKEN_REGION_PUNCTUATION),
    { op: "i32.lt_u" },
    { op: "i32.and" },
  ];
  if (firstUnit?.exception !== undefined)
    body.push(get(edge.result), n(ASCII_TOKEN_REGION_WORD | firstUnit.exception), { op: "i32.ne" }, { op: "i32.and" });
  if (options) body.push(n(ASCII_WORD_ENTRY_METHODS_PROVED | ASCII_WORD_ENTRY_OPTIONS_PROVED), { op: "i32.mul" });
  return { firstUnit, body };
}

/**
 * The dispatch word edge certifies the two cursor methods. A guarded method
 * call can carry this fact only through a live lookup; binding on a miss may
 * have run a getter, even when it returns the original function.
 */
export function forwardAsciiWordProofs(
  mod: PhysicalModuleStorage<NeutralInstr>,
  d: AsciiWordProofLayout,
  dispatch: number,
  wordEntry: number,
  bridges: ReadonlyMap<number, Bridge>,
): AsciiWordValueSite[] {
  const { functions, globals } = mod;
  const types = indexPhysicalTypes(mod.types).entries;
  const signature = (fn: WasmFunction<NeutralInstr>) => {
    const sig = types[fn.typeIdx]?.definition;
    return sig?.kind === "func" ? sig : undefined;
  };
  const target = (op: NeutralInstr | undefined) =>
    op?.op === "call" ? physicalFunctionIndex(mod, op.funcIdx) : undefined;
  const literal = (op: NeutralInstr | undefined) =>
    op?.op === "global.get" && literalPropertyKey(globals[op.index], d.hashedString) ? op.index : undefined;
  const hash = (key: number) => {
    const init = globals[key]!.init;
    const value = integer(init.at(-6));
    return init.at(-7)?.op === "sequence.new_fixed" && value !== 0 ? value : undefined;
  };
  const branch = (ops: NeutralInstr[], i: number, input: number, constant: number, test: "i32.ge_s" | "i32.ge_u") => {
    const [arg, limit, compare, cond] = ops.slice(i, i + 4);
    return local(arg) === input && integer(limit) === constant && compare?.op === test && cond?.op === "if"
      ? cond
      : undefined;
  };
  const edge = (ops: NeutralInstr[], i: number, owner: number, view: number) => {
    const [base, vector, slot, map, entry, save, nil, arm, savedView, invoke] = ops.slice(i, i + 10);
    if (
      local(base) !== owner ||
      local(vector) !== view ||
      integer(slot) === undefined ||
      map?.op !== "sequence.get" ||
      map.type !== d.propMap ||
      entry?.op !== "record.get" ||
      entry.type !== d.propEntry ||
      entry.field !== PROP_ENTRY_FIELD.value ||
      save?.op !== "local.tee" ||
      save.index === owner ||
      save.index === view ||
      nil?.op !== "object.is_null" ||
      arm?.op !== "if" ||
      arm.else?.length !== 1 ||
      local(arm.else[0]) !== save.index ||
      local(savedView) !== view ||
      arm.then.length !== 5 ||
      local(arm.then[0]) !== owner ||
      integer(arm.then[2]) === undefined ||
      integer(arm.then[3]) !== integer(slot) ||
      target(arm.then[4]) !== d.binder
    )
      return;
    const key = literal(arm.then[1]),
      wrapper = target(invoke);
    const bridge = wrapper === undefined ? undefined : bridges.get(wrapper);
    const type = wrapper === undefined ? undefined : signature(functions[wrapper]!);
    if (key === undefined || wrapper === undefined || invoke?.op !== "call" || !bridge || type?.params.length !== 3)
      return;
    const entrySig = signature(functions[bridge.entry]!);
    const viewType = entrySig?.params.at(-1);
    if (viewType?.kind !== "ref_null" || viewType.typeIdx !== d.propMap) return;
    const hit = functions[wrapper]!.body[0];
    if (
      hit?.op !== "block" ||
      bridge.call < 10 ||
      target(hit.body[bridge.call]) !== bridge.entry ||
      !hit.body.slice(10, bridge.call).every(guardedOperand)
    )
      return;

    return { key, wrapper, bridge, cached: save.index, invoke };
  };
  const forwards = new Map<number, number>();
  const valueSites: AsciiWordValueSite[] = [];
  let nextType = types.length;
  const append = (
    index: number,
    rewrite: (ops: NeutralInstr[], proof: number) => NeutralInstr[],
    adapter: boolean,
    split?: NullableSuccess,
  ): number => {
    const previous = forwards.get(index);
    if (previous !== undefined) return previous;
    const fn = functions[index]!,
      sig = signature(fn)!,
      proof = sig.params.length;
    const physical = nextType++;
    const renamed = (ops: NeutralInstr[]): NeutralInstr[] => {
      const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
      const shift = (body: NeutralInstr[]): NeutralInstr[] => {
        const previous = memo.get(body);
        if (previous) return previous;
        const out: NeutralInstr[] = [];
        memo.set(body, out);
        for (const op of body)
          out.push(
            isLocalAccess(op) && op.index >= proof
              ? { ...op, index: op.index === split?.saved ? proof + 1 : op.index + 1 }
              : rewriteChildren(op, shift),
          );
        return out;
      };
      return shift(ops);
    };
    mod.types.push({ kind: "func", params: [...sig.params, i32], results: sig.results });
    const body = rewrite(renamed(split?.head ?? fn.body), proof);
    if (split) {
      // The tail stays at function-body depth and keeps the original parameter
      // and local indices, including the default-null result local.
      const cold = functions.push({ ...fn, name: "__module_cold_chunk_word_" + index, body: split.tail }) - 1;
      body.push(...sig.params.map((_, i) => get(i)), call(cold));
    }
    const clone =
      functions.push({
        ...fn,
        exported: false,
        name: fn.name + "__checked_word",
        typeIdx: physical,
        locals: split ? [fn.locals[split.saved - proof]!] : fn.locals,
        body,
      }) - 1;
    if (adapter) {
      functions[index] = {
        ...fn,
        locals: [],
        body: [...sig.params.map((_, i) => get(i)), { op: "i32.const", value: 0 }, call(clone)],
      };
    }
    forwards.set(index, clone);
    return clone;
  };

  const adaptWrapper = (matched: NonNullable<ReturnType<typeof edge>>, entry: number) =>
    append(
      matched.wrapper,
      (ops, proof) => {
        const block = ops[0];
        if (block?.op !== "block") throw new Error("Missing guarded word bridge");
        const { call: at } = matched.bridge;
        const body = [...block.body.slice(0, at), get(proof), call(entry), ...block.body.slice(at + 1)];
        return [{ ...block, body }, ...ops.slice(1)];
      },
      false,
    );

  for (const [index, fn] of [...functions].entries()) {
    const sig = signature(fn);
    if (!sig || sig.params.at(-1)?.kind !== "ref_null") continue;
    const ops = fn.body;
    const at = ops.findIndex((op) => target(op) === dispatch);
    if (at < ASCII_TOKEN_REGION_PARAMETERS + 1) continue;
    const args = ops.slice(at - ASCII_TOKEN_REGION_PARAMETERS - 1, at);
    const owner = local(args[0]),
      view = local(args.at(-1)),
      result = ops[at + 1];
    if (
      !args.every(atomic) ||
      owner === undefined ||
      view === undefined ||
      result?.op !== "local.set" ||
      result.index === owner ||
      result.index === view
    )
      continue;
    const admitted = branch(ops, at + 2, result.index, 0, "i32.ge_s");
    if (!admitted) continue;
    let offset = 0;
    const punctuation = branch(admitted.then, 0, result.index, ASCII_TOKEN_REGION_PUNCTUATION, "i32.ge_u");
    if (punctuation) {
      if (punctuation.then.at(-1)?.op !== "return" || punctuation.else?.length) continue;
      let writes = false;
      walkInstructionDag(punctuation.then, (op) => {
        if (isLocalAccess(op) && op.op !== "local.get" && op.index === result.index) writes = true;
      });
      if (writes) continue;
      offset = 4;
    }
    const route = branch(admitted.then, offset, result.index, ASCII_TOKEN_REGION_WORD, "i32.ge_u");
    if (!route || route.then.length !== 11 || route.then[10]?.op !== "drop") continue;
    const first = edge(route.then, 0, owner, view);
    if (!first || first.cached === result.index) continue;
    const middle = functions[first.bridge.entry]!,
      middleSig = signature(middle);
    if (!middleSig) continue;
    const second = edge(middle.body, 0, first.bridge.receiver, middleSig.params.length - 1);
    if (!second || new Set([first.wrapper, first.bridge.entry, second.wrapper, second.bridge.entry]).size !== 4)
      continue;
    const leaf = functions[second.bridge.entry]!,
      leafSig = signature(leaf);
    if (
      !leafSig ||
      target(leaf.body[ASCII_WORD_ENTRY_PARAMETERS + 1]) !== wordEntry ||
      !leaf.body.slice(0, ASCII_WORD_ENTRY_PARAMETERS + 1).every(atomic)
    )
      continue;
    if (
      local(leaf.body[0]) !== second.bridge.receiver ||
      local(leaf.body[ASCII_WORD_ENTRY_PARAMETERS]) !== leafSig.params.length - 1 ||
      integer(leaf.body[ASCII_WORD_ENTRY_METHOD_PROOF]) !== 0
    )
      continue;
    const proof = wordEdgeProof(
      args,
      leaf.body,
      { cached: first.cached, result: result.index, methods: [first.key, second.key] },
      literal,
      hash,
    );
    if (!proof) continue;

    const leafProof = append(
      second.bridge.entry,
      (ops, proof) => {
        ops[ASCII_WORD_ENTRY_METHOD_PROOF] = get(proof);
        return ops;
      },
      true,
      nullableSuccessPrefix(leaf, leafSig, ASCII_WORD_ENTRY_PARAMETERS + 1),
    );
    const secondProof = adaptWrapper(second, leafProof);
    const middleProof = append(
      first.bridge.entry,
      (ops, proof) => {
        const oldCache = second.cached;
        const cache = oldCache < proof ? oldCache : oldCache + 1;
        ops.splice(
          9,
          1,
          get(proof),
          { op: "i32.const", value: 0 },
          get(cache),
          { op: "object.is_null" },
          { op: "i32.eqz" },
          { op: "select" },
          { ...second.invoke, funcIdx: secondProof },
        );
        return ops;
      },
      true,
    );
    const firstProof = adaptWrapper(first, middleProof);
    const then = [...route.then];
    then.splice(9, 1, ...proof.body, { ...first.invoke, funcIdx: firstProof });
    const upper = [...admitted.then];
    upper[offset + 3] = { ...route, then };
    const body = [...ops];
    body[at + 5] = { ...admitted, then: upper };
    functions[index] = { ...fn, body };
    valueSites.push({
      caller: index,
      ...(d.dispatchWrites && { realm: { dispatch, writes: d.dispatchWrites } }),
      firstUnitFrom: proof.firstUnit ? dispatch : undefined,
      chain: [firstProof, middleProof, secondProof, leafProof, wordEntry],
    });
  }
  return valueSites;
}
