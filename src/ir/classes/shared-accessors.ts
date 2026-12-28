// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Share the code of nested accessors, retaining each closure, its lexical cells
 * and its own function object. This runs before dynamic legalization. */
import { ts } from "../../ts-api.js";
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { irUnitFuncRef } from "../core/callable-bindings.js";
import { asValueId, forEachInstrDeep, mapNestedBuffers, type IrFunction, type IrInstr } from "../core/nodes.js";
import { irString } from "../core/types.js";
import type { IrUnitId } from "../identity.js";
import type { LoweredFunctionResult } from "../lowering/ast-context.js";
import { preparedIrDataMismatch } from "../program/data.js";

// Only an opaque family key crosses the lowering boundary. Do not retain ASTs
// on the resulting IR or share across classes or kinds of accessor.
const families = new WeakMap<ts.Node, { read: object; write: object }>();
const members = new WeakMap<IrFunction, object>();

function special(node: ts.Node): boolean {
  if (
    node.kind === ts.SyntaxKind.SuperKeyword ||
    ts.isPrivateIdentifier(node) ||
    ts.isFunctionLike(node) ||
    ts.isClassLike(node) ||
    (ts.isIdentifier(node) && (node.text === "eval" || node.text === "arguments"))
  )
    return true;
  return ts.forEachChild(node, (child) => special(child) || undefined) === true;
}

export function rememberAccessor(node: ts.Node, fn: IrFunction): IrFunction {
  if (
    ts.isAccessor(node) &&
    ts.isClassLike(node.parent) &&
    !fn.sourceUnit &&
    fn.closureSubtype &&
    !node.modifiers?.length &&
    !ts.isComputedPropertyName(node.name) &&
    !ts.isPrivateIdentifier(node.name) &&
    node.body &&
    !special(node.body)
  ) {
    let pair = families.get(node.parent);
    if (!pair) families.set(node.parent, (pair = { read: {}, write: {} }));
    members.set(fn, ts.isGetAccessor(node) ? pair.read : pair.write);
  }
  return fn;
}

interface Candidate {
  fn: IrFunction;
  texts: string[];
}

function rewrite(fn: IrFunction, replace: (i: IrInstr) => readonly IrInstr[]): IrFunction {
  const block = (items: readonly IrInstr[]): IrInstr[] => items.flatMap((i) => replace(mapNestedBuffers(i, block)));
  return { ...fn, blocks: fn.blocks.map((b) => ({ ...b, instrs: block(b.instrs) })) };
}

/** Compare resolved operations, including every binding id, slot, kind of
 * capture, exception edge, call target and representation. Only literal data
 * and fresh ids belonging to the lifted implementation may vary. */
function candidate(fn: IrFunction, first: IrFunction): (Candidate & { normalized: IrFunction }) | undefined {
  const texts: string[] = [];
  let eligible = true;
  const normalized = rewrite(fn, (i) => {
    if (i.site || i.kind === "closure.new" || i.kind.startsWith("class.") || i.kind.includes("abort")) eligible = false;
    const instruction = i.alloc === undefined ? i : { ...i, alloc: undefined };
    if (instruction.kind !== "string.const") return [instruction];
    if (instruction.message || instruction.storage || instruction.materializer) eligible = false;
    texts.push(instruction.value);
    return [{ ...instruction, value: "" }];
  });
  if (!eligible || !texts.length || texts.length > 24) return;
  return { fn, texts, normalized: { ...normalized, name: first.name, unitId: first.unitId, ordinal: first.ordinal } };
}

interface Target {
  body: IrFunction;
  texts: string[];
}

/** A repeated constant in different positions need not be the same constant
 * in another member. Use a separate capture for each differing position. */
function plan(group: Candidate[], targets: Map<IrUnitId, Target>, allocations: AllocSiteRegistry) {
  if (group.length < 3) return;
  const first = group[0]!;
  const fields = first.fn.closureSubtype!.captureFieldTypes;
  const positions = first.texts.flatMap((s, k) => (group.some((row) => row.texts[k] !== s) ? [k] : []));
  if (!positions.length || positions.length > 6) return;
  let index = 0;
  const code = rewrite(first.fn, (i) => {
    if (i.kind !== "string.const") return [i];
    const slot = positions.indexOf(index++);
    if (slot < 0) return [i];
    if (i.alloc !== undefined) allocations.retire(i.alloc);
    return [
      {
        kind: "closure.cap",
        self: first.fn.params[0]!.value,
        index: fields.length + slot,
        result: i.result,
        resultType: irString,
      },
    ];
  });
  const body = {
    ...code,
    closureSubtype: { ...code.closureSubtype!, captureFieldTypes: [...fields, ...positions.map(() => irString)] },
  };
  for (const { fn, texts } of group) {
    if (fn !== first.fn)
      for (const block of fn.blocks)
        for (const root of block.instrs)
          forEachInstrDeep(root, (i) => {
            if (i.alloc !== undefined) allocations.retire(i.alloc);
          });
    targets.set(fn.unitId, { body, texts: positions.map((k) => texts[k]!) });
  }
}

function redirect(fn: IrFunction, targets: Map<IrUnitId, Target>, allocations: AllocSiteRegistry): IrFunction {
  let count = fn.valueCount;
  if (!fn.blocks.length) return fn;
  const changed = rewrite(fn, (i) => {
    if (i.kind !== "closure.new" || i.liftedFunc.binding.kind !== "unit") return [i];
    const target = targets.get(i.liftedFunc.binding.unitId);
    if (!target) return [i];
    const constants = target.texts.map((value) => ({
      kind: "string.const" as const,
      value,
      result: asValueId(count++),
      resultType: irString,
      alloc: allocations.fresh("string", irString),
    }));
    return [
      ...constants,
      {
        ...i,
        liftedFunc: irUnitFuncRef(target.body),
        captureFieldTypes: target.body.closureSubtype!.captureFieldTypes,
        captures: [...i.captures, ...constants.map((c) => c.result)],
      },
    ];
  });
  return count === fn.valueCount ? fn : { ...changed, valueCount: count };
}

export function shareAccessors(input: LoweredFunctionResult, allocations: AllocSiteRegistry): LoweredFunctionResult {
  const classes = new Map<object, Map<number, { normalized: IrFunction; entries: Candidate[] }>>();
  for (const fn of input.lifted) {
    const node = members.get(fn);
    if (!node) continue;
    let groups = classes.get(node);
    if (!groups) classes.set(node, (groups = new Map()));
    const key = fn.valueCount;
    const group = groups.get(key);
    const item = candidate(fn, group?.entries[0]?.fn ?? fn);
    if (!item || (group && preparedIrDataMismatch(group.normalized, item.normalized) !== undefined)) continue;
    const entry = { fn, texts: item.texts };
    if (group) group.entries.push(entry);
    else groups.set(key, { normalized: item.normalized, entries: [entry] });
  }
  const targets = new Map<IrUnitId, Target>();
  for (const groups of classes.values()) for (const group of groups.values()) plan(group.entries, targets, allocations);
  if (!targets.size) return input;
  const retained = (id: IrUnitId) => !targets.has(id) || targets.get(id)!.body.unitId === id;
  return {
    ...input,
    main: redirect(input.main, targets, allocations),
    lifted: input.lifted
      .filter((fn) => retained(fn.unitId))
      .map((fn) => targets.get(fn.unitId)?.body ?? redirect(fn, targets, allocations)),
    liftedUnitProvenance: input.liftedUnitProvenance.filter((row) => retained(row.id)),
  };
}
