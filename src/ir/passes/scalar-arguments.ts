// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10112) A private scalar calling convention for small, non-escaping arguments vectors. */
import { createDerivedIrUnitId } from "../../shared/contracts/identity-values.js";
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { functionContents } from "../analysis/function-contents.js";
import { useCountsOf } from "../analysis/function-uses.js";
import { definitionsOf, type IrDefinitions } from "../analysis/value-ranges.js";
import { irIntrinsicFuncRef, irUnitFuncRef } from "../callable-bindings.js";
import {
  IR_CLOSURE_ARGUMENT,
  IR_CLOSURE_ARGUMENTS_LENGTH,
  IR_CLOSURE_EXTRAS_VECTOR,
  IR_CLOSURE_PUBLISH_ARGC,
  publishExtrasArity,
  readsCallFrame,
} from "../core/closure-invocation-callables.js";
import {
  calledIntrinsic,
  forEachBodyInstruction,
  isDirectUnitCall,
  isPlainCarrier,
  suspendsFunction,
} from "../core/node-questions.js";
import { irVal } from "../core/types.js";
import type { IrDerivedUnitProvenance, IrUnitId } from "../identity.js";
import { mapArray, type IrFunction, type IrInstr, type IrParam, type IrInstrCall, type IrValueId } from "../nodes.js";
import { hasCountedStringAppend } from "../strings/counted-string-append-provenance.js";
import { copiedBlocks, fitsValueBudget } from "./copy-function.js";
import { F64, NewValues } from "./new-values.js";
import { rewriteBlocks } from "./rewriting.js";
import { withStringGuards } from "./string-identity.js";

const carrier = irVal({ kind: "externref" });

/** The entry consumes exactly one frame. Reject a vector used by a return, an alias or an opaque operation. */
function argumentFrame(fn: IrFunction) {
  if (
    fn.params.length ||
    fn.blocks.length !== 1 ||
    fn.closureSubtype ||
    fn.asyncRuntime ||
    fn.properTail ||
    fn.realmOfParameter !== undefined ||
    suspendsFunction(fn) ||
    hasCountedStringAppend(fn)
  )
    return;
  const entry = fn.blocks[0]!.instrs;
  const at = entry.findIndex(
    (i) =>
      i.kind !== "slot.write" &&
      i.kind !== "const" &&
      !(i.kind === "intrinsic" && i.id === "js.value.undefined" && !i.provider),
  );
  const vector = entry[at],
    length = entry[at + 1];
  if (
    vector?.kind !== "call" ||
    vector.args.length ||
    vector.result === null ||
    vector.alloc !== undefined ||
    calledIntrinsic(vector) !== IR_CLOSURE_EXTRAS_VECTOR ||
    length?.kind !== "call" ||
    length.args.length ||
    length.result === null ||
    length.alloc !== undefined ||
    calledIntrinsic(length) !== IR_CLOSURE_ARGUMENTS_LENGTH
  )
    return;
  let reads = 0,
    unsafe = false;
  forEachBodyInstruction(fn, (i) => {
    if (i === vector || i === length) return;
    if (i.kind === "raw.wasm") unsafe = true;
    const target = calledIntrinsic(i);
    if (target && readsCallFrame(target)) unsafe = true;
    if (
      i.kind === "call" &&
      target === IR_CLOSURE_ARGUMENT &&
      i.args.length === 2 &&
      i.args[0] === vector.result &&
      i.result !== null &&
      isPlainCarrier(i.resultType) &&
      i.alloc === undefined
    )
      reads++;
  });
  if (unsafe || !reads || reads !== useCountsOf(fn)[vector.result]) return;
  return { vector: vector.result, length: length.result };
}

/** Match the runtime's saturating conversion and undefined for an out-of-range index. */
function pick(i: IrInstrCall, params: readonly IrParam[], fresh: NewValues, out: IrInstr[]) {
  const index = fresh.word({ kind: "unary", op: "i32.trunc_sat_f64_u", rand: i.args[1]! }, i, out);
  let other = fresh.next();
  out.push({
    kind: "intrinsic",
    id: "js.value.undefined",
    version: 1,
    args: [],
    result: other,
    resultType: carrier,
    site: i.site,
  });
  for (let n = params.length - 1; n >= 0; n--) {
    const condition = fresh.word(
      { kind: "binary", op: "i32.eq", lhs: index, rhs: fresh.constantWord(n, i, out) },
      i,
      out,
    );
    const result = n ? fresh.next() : i.result!;
    out.push({
      kind: "if",
      cond: condition,
      then: [],
      thenValue: params[n]!.value,
      else: [],
      elseValue: other,
      result,
      resultType: carrier,
      site: i.site,
    });
    other = result;
  }
}

function scalarVersion(fn: IrFunction, unitId: IrUnitId, arity: number, registry: AllocSiteRegistry) {
  const frame = argumentFrame(fn);
  if (!frame) return;
  const fresh = new NewValues(fn.valueCount);
  const params = Array.from({ length: arity }, (_, n) => ({ name: "arg" + n, value: fresh.next(), type: carrier }));
  const copy = {
    ...fn,
    unitId,
    name: fn.name + "$args" + arity,
    params,
    exported: false,
    blocks: copiedBlocks(fn, unitId, registry),
  };
  const blocks = rewriteBlocks(copy, (i, out) => {
    if (i.result === frame.vector) return;
    if (i.result === frame.length)
      out.push({
        kind: "const",
        value: { kind: "f64", value: arity },
        result: i.result,
        resultType: F64,
        site: i.site,
      });
    else if (i.kind === "call" && i.args[0] === frame.vector && calledIntrinsic(i) === IR_CLOSURE_ARGUMENT)
      pick(i, params, fresh, out);
    else out.push(i);
  });
  return { ...copy, blocks, valueCount: fresh.valueCount };
}

function extrasAt(i: IrInstr, publish: IrInstr | undefined, defs: IrDefinitions) {
  if (
    !isDirectUnitCall(i) ||
    i.args.length ||
    i.alloc !== undefined ||
    publish?.kind !== "call" ||
    publish.result !== null ||
    publish.alloc !== undefined
  )
    return;
  const arity = publishExtrasArity(calledIntrinsic(publish) ?? "");
  if (!arity || arity > 3 || publish.args.length !== arity + 1) return;
  const count = defs.get(publish.args[0]!);
  if (count?.kind !== "const" || count.value.kind !== "i32" || count.value.value !== 0) return;
  return { arity, publish, parentId: i.target.binding.unitId };
}

/** Every argument was evaluated before publication. Leave the global frame as the callee would after
 * consuming it, even when a nested call or an exception follows. Recompute effects for both new calls. */
function replacePair(call: IrInstr, publish: IrInstrCall, copy: IrFunction, fresh: NewValues, out: IrInstr[]) {
  const args = publish.args.slice(1);
  out.pop();
  const empty = fresh.constantWord(-1, publish, out);
  out.push({
    kind: "call",
    target: irIntrinsicFuncRef(IR_CLOSURE_PUBLISH_ARGC),
    args: [empty],
    site: publish.site,
    result: null,
    resultType: null,
  });
  out.push({
    kind: "call",
    target: irUnitFuncRef(copy),
    args,
    result: call.result,
    resultType: call.resultType,
    site: call.site,
  });
  return args;
}

/** A string-typed source is only a cost hint. Other sites of the same
 * arity share this version and can pass arbitrary values. */
function textSource(value: IrValueId, defs: IrDefinitions) {
  let op = defs.get(value);
  while (op?.kind === "coerce.to_externref") op = defs.get(op.value);
  return op?.resultType?.kind === "string";
}

/** Bound code growth to one small private version per callee. All other entry points keep the vector ABI. */
export function scalarArguments(
  input: readonly IrFunction[],
  registry: AllocSiteRegistry,
  identities?: ReadonlySet<IrUnitId>,
) {
  const takesText = new Set<IrFunction>();
  const sources = new Map(input.map((fn) => [fn.unitId, fn]));
  const made: IrFunction[] = [];
  const derivedUnits: IrDerivedUnitProvenance[] = [];
  const tried = new Map<IrUnitId, IrFunction | undefined>();
  function version(parentId: IrUnitId, arity: number) {
    const old = tried.get(parentId);
    if (tried.has(parentId)) return old?.params.length === arity ? old : undefined;
    const fn = sources.get(parentId);
    if (!fn || !fitsValueBudget(fn, 192)) return;
    const origin = { parentId, role: "fixed-extras", ordinal: arity } as const;
    const id = createDerivedIrUnitId(origin);
    const copy = scalarVersion(fn, id, arity, registry);
    if (copy) {
      made.push(copy);
      derivedUnits.push({ ...origin, id });
    }
    tried.set(parentId, copy);
    return copy;
  }
  const functions = mapArray(input, (fn) => {
    if (suspendsFunction(fn) || fn.asyncRuntime) return fn;
    const contents = functionContents(fn);
    if (
      !contents.ofKind("call").some((i) => publishExtrasArity(calledIntrinsic(i) ?? "") !== undefined) ||
      contents.ofKind("raw.wasm").length
    )
      return fn;
    const defs = definitionsOf(fn);
    const fresh = new NewValues(fn.valueCount);
    const blocks = rewriteBlocks(fn, (i, out) => {
      const pair = extrasAt(i, out.at(-1), defs);
      const copy = pair && version(pair.parentId, pair.arity);
      if (pair && copy) {
        const args = replacePair(i, pair.publish, copy, fresh, out);
        if (identities?.size && args.every((v) => textSource(v, defs))) takesText.add(copy);
      } else out.push(i);
    });
    return blocks === fn.blocks ? fn : { ...fn, blocks, valueCount: fresh.valueCount };
  });
  if (!made.length) return { functions: input, derivedUnits };
  const copies = made.map((fn) => (identities && takesText.has(fn) ? withStringGuards(fn, identities) : fn));
  return { functions: [...functions, ...copies], derivedUnits };
}
