// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Share the code of nested accessors, retaining each closure, its lexical cells
 * and its own function object. Compare the operations chosen for each
 * literal key by dynamic legalization before making its text a capture. */
import { NATIVE_REALM_CATALOG } from "../../runtime/contracts/native-realm-catalog.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { irUnitFuncRef } from "../core/callable-bindings.js";
import { closureMethodArity, taggedArity } from "../core/closure-invocation-callables.js";
import { RUN_TIME_ABORT_INTRINSICS } from "../core/intrinsics.js";
import { forEachBodyInstruction, suspendsFunction } from "../core/node-questions.js";
import {
  asValueId,
  collectTerminatorUses,
  directUses,
  type IrBlock,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrInstrStringConst,
  type IrValueId,
} from "../core/nodes.js";
import type { LegalizationProgram } from "./dynamic-value-kinds.js";
import { irString } from "../core/types.js";
import { ERROR_FUNCTION_NAMES, V8_ERROR_KEYS } from "./builtin-prototype-keys.js";
import { preparedIrDataMismatch } from "./data.js";
import { propertyErrorOfHelper } from "./dynamic-property-errors.js";
import { SHARED_NAMED_WRITE } from "./dynamic-shared-member-access.js";
import { CONSTRUCT_HELPER } from "./to-primitive-variants.js";
import { irOrdinaryObjectCallableDeclaration } from "../runtime/ordinary-object-callables.js";

// Named accesses keep members alive in native-realm-requirements. Keep every
// catalog key and the additional V8 error names literal, including aliases.
const realmKeys: ReadonlySet<string> = new Set([
  ...NATIVE_REALM_CATALOG.intrinsics.flatMap((row) => row.properties.map(({ key }) => key.value)),
  ...V8_ERROR_KEYS,
  ...ERROR_FUNCTION_NAMES,
]);

const bodyValues = (fn: IrFunction) => fn.valueCount - fn.params.length;

interface Sharing {
  readonly familyOf: (original: IrFunction) => object | undefined;
  readonly allocations: AllocSiteRegistry;
  readonly readBase?: LegalizationProgram["propertyReadBase"];
  readonly rewriteBlocks: (fn: IrFunction, rewrite: (i: IrInstr, out: IrInstr[]) => void) => readonly IrBlock[];
}

interface Candidate {
  fn: IrFunction;
  literals: IrInstrStringConst[];
}

/** Compare resolved operations, including every binding id, slot, kind of
 * capture, exception edge, call target and representation. Only literal data
 * and fresh ids belonging to the lifted implementation may vary. */
function candidate(fn: IrFunction, { rewriteBlocks }: Sharing) {
  const literals: IrInstrStringConst[] = [];
  let eligible = true;
  const blocks = rewriteBlocks(fn, (i, out) => {
    if (
      i.site !== undefined ||
      i.kind === "closure.new" ||
      i.kind.startsWith("class.") ||
      (i.kind === "intrinsic" && RUN_TIME_ABORT_INTRINSICS.has(i.id)) ||
      (i.kind === "string.const" && (i.message || i.storage || i.materializer))
    )
      eligible = false;
    if (!eligible) {
      out.push(i);
      return;
    }
    const instruction = i.alloc === undefined ? i : { ...i, alloc: undefined };
    if (instruction.kind === "string.const") {
      literals.push(instruction);
      out.push({ ...instruction, value: "" });
    } else out.push(instruction);
  });
  if (!eligible || !literals.length || literals.length > 24) return;
  const fixed = literals.map(({ value }) => (realmKeys.has(value) ? value : null));
  const normalized = { ...fn, blocks, name: undefined, unitId: undefined, ordinal: undefined, fixed };
  return { normalized, literals };
}

/** Only an operand whose contract accepts runtime text. Record initializer
 * slots, arguments mappings and global bindings all require literal keys. */
function acceptsText(call: IrInstrCall, index: number, readBase?: IrUnitId): boolean {
  const binding = call.target.binding;
  if (binding.kind === "unit") return binding.unitId === readBase && index === 1;
  if (binding.kind === "runtime") {
    if (index === 0) return propertyErrorOfHelper(binding.symbol) !== undefined;
    if (taggedArity(binding.symbol, CONSTRUCT_HELPER) !== undefined) return true;
    return index === 1 && SHARED_NAMED_WRITE.functions.some(([symbol]) => symbol === binding.symbol);
  }
  if (binding.kind !== "intrinsic") return false;
  if (index >= 2 && closureMethodArity(binding.symbol) !== undefined) return true;
  const feature = irOrdinaryObjectCallableDeclaration(call.target)?.feature;
  return feature === "js.object.define-data"
    ? index === 2
    : index === 1 && (feature === "js.object.get" || feature === "js.object.set");
}

/** Follow every use, including representation erasure (nativeValueOriginal).
 * All group members have the same SSA edges, so check the first body once. */
function canCapture(fn: IrFunction, values: readonly IrValueId[], readBase?: IrUnitId): boolean {
  const fixed = new Set(fn.blocks.flatMap(collectTerminatorUses));
  const sources = new Map<IrValueId, IrValueId>();
  forEachBodyInstruction(fn, (i) => {
    if (i.kind === "coerce.to_externref") sources.set(i.result!, i.value);
    else if (i.kind === "call") {
      for (const [index, operand] of i.args.entries()) if (!acceptsText(i, index, readBase)) fixed.add(operand);
    } else for (const operand of directUses(i)) fixed.add(operand);
  });
  for (const value of fixed) {
    const source = sources.get(value);
    if (source !== undefined) fixed.add(source);
  }
  return !values.some((value) => fixed.has(value));
}

interface Target {
  body: IrFunction;
  texts: string[];
}

function sharedBody(fn: IrFunction, values: readonly IrValueId[], { allocations, rewriteBlocks }: Sharing): IrFunction {
  const fields = fn.closureSubtype!.captureFieldTypes;
  const blocks = rewriteBlocks(fn, (i, out) => {
    const slot = i.kind === "string.const" ? values.indexOf(i.result!) : -1;
    if (slot < 0) {
      out.push(i);
      return;
    }
    if (i.alloc !== undefined) allocations.retire(i.alloc);
    out.push({
      kind: "closure.cap",
      self: fn.params[0]!.value,
      index: fields.length + slot,
      result: i.result,
      resultType: irString,
    });
  });
  return {
    ...fn,
    blocks,
    closureSubtype: { ...fn.closureSubtype!, captureFieldTypes: [...fields, ...values.map(() => irString)] },
  };
}

/** A repeated constant in different positions need not be the same constant
 * in another member. Use a separate capture for each differing position. */
function plan(group: Candidate[], targets: Map<IrUnitId, Target>, sharing: Sharing) {
  if (group.length < 3) return;
  const first = group[0]!;
  const positions = first.literals.flatMap(({ value }, k) =>
    group.some((row) => row.literals[k]!.value !== value) ? [k] : [],
  );
  if (!positions.length || positions.length > 6) return;
  // Keep a margin for the cost of each extra capture. Each removed body
  // saves its values, but every closure must now supply the differing texts.
  const saved = (group.length - 1) * bodyValues(first.fn) - group.length * positions.length;
  if (saved < 2048) return;
  const values = positions.map((k) => first.literals[k]!.result!);
  const binding = sharing.readBase?.ref.binding;
  if (!canCapture(first.fn, values, binding?.kind === "unit" ? binding.unitId : undefined)) return;
  const body = sharedBody(first.fn, values, sharing);
  for (const { fn, literals } of group) {
    if (fn !== first.fn)
      forEachBodyInstruction(fn, (i) => {
        if (i.alloc !== undefined) sharing.allocations.retire(i.alloc);
      });
    targets.set(fn.unitId, { body, texts: positions.map((k) => literals[k]!.value) });
  }
}

function redirect(fn: IrFunction, targets: Map<IrUnitId, Target>, { allocations, rewriteBlocks }: Sharing): IrFunction {
  let count = fn.valueCount;
  const blocks = rewriteBlocks(fn, (i, out) => {
    if (i.kind !== "closure.new" || i.liftedFunc.binding.kind !== "unit" || !targets.has(i.liftedFunc.binding.unitId)) {
      out.push(i);
      return;
    }
    const target = targets.get(i.liftedFunc.binding.unitId)!;
    const constants = target.texts.map((value) => ({
      kind: "string.const" as const,
      value,
      result: asValueId(count++),
      resultType: irString,
      alloc: allocations.fresh("string", irString),
    }));
    out.push(...constants, {
      ...i,
      liftedFunc: irUnitFuncRef(target.body),
      captureFieldTypes: target.body.closureSubtype!.captureFieldTypes,
      captures: [...i.captures, ...constants.map((c) => c.result)],
    });
  });
  return blocks === fn.blocks ? fn : { ...fn, blocks, valueCount: count };
}

interface Group {
  readonly normalized: NonNullable<ReturnType<typeof candidate>>["normalized"];
  readonly entries: Candidate[];
}

/** Equal sizes are only a quick filter. A built-in read can have the same size
 * as a whole family of ordinary reads. Bound comparisons on unrelated bodies. */
function groupsOf(lifted: readonly IrFunction[], legalized: readonly IrFunction[], sharing: Sharing) {
  const classes = new Map<object, Map<number, Group[]>>();
  const groups: Group[] = [];
  for (const [index, original] of lifted.entries()) {
    const family = sharing.familyOf(original);
    const fn = legalized[index + 1];
    if (!family || bodyValues(original) < 16 || fn?.unitId !== original.unitId) continue;
    const item = candidate(fn, sharing);
    if (!item) continue;
    let sizes = classes.get(family);
    if (!sizes) classes.set(family, (sizes = new Map()));
    let peers = sizes.get(fn.valueCount);
    if (!peers) sizes.set(fn.valueCount, (peers = []));
    let group = peers.find((g) => preparedIrDataMismatch(g.normalized, item.normalized) === undefined);
    if (!group) {
      if (peers.length >= 8) continue;
      group = { normalized: item.normalized, entries: [] };
      peers.push(group);
      groups.push(group);
    }
    group.entries.push({ fn, literals: item.literals });
  }
  return groups;
}

export function shareAccessors(lifted: readonly IrFunction[], legalized: readonly IrFunction[], sharing: Sharing) {
  if (lifted.length < 3 || legalized.some(suspendsFunction)) return;
  const targets = new Map<IrUnitId, Target>();
  for (const group of groupsOf(lifted, legalized, sharing)) plan(group.entries, targets, sharing);
  if (!targets.size) return;
  const retained = (id: IrUnitId) => !targets.has(id) || targets.get(id)!.body.unitId === id;
  const functions = legalized
    .filter((fn) => retained(fn.unitId))
    .map((fn) => {
      const body = targets.get(fn.unitId)?.body ?? redirect(fn, targets, sharing);
      if (body !== fn && sharing.readBase?.usedBy.has(fn)) sharing.readBase.usedBy.add(body);
      return body;
    });
  return { functions, retained };
}
