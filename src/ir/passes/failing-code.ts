// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10696) Code that ends with a `throw`. It runs at most once in a call and nothing of the function runs after it, so an
 * object that only this code hands on can be made there and nowhere else.
 */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { type IrEffects, ownEffectsOf, writesMemory } from "../analysis/effects.js";
import { rememberedByFunction } from "../analysis/function-answers.js";
import { irUnitFuncRef } from "../core/callable-bindings.js";
import { fillsCache, isLoop, isView } from "../core/node-questions.js";
import {
  asValueId,
  forEachInstrDeep,
  mapArray,
  mapNestedBuffers,
  nestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrClassNew,
  type IrValueId,
} from "../core/nodes.js";
import { NOTHING } from "../core/statements.js";
import { inlineFieldOf, irVal } from "../core/types.js";
import { equalObject, type View, viewsAgain } from "./equal-objects.js";
import { renameInstrOperands } from "./inline-small.js";

type Buffer = readonly IrInstr[];

const EXTERNREF = irVal({ kind: "externref" });
const NO_CODE: ReadonlySet<IrInstr> = new Set();

/** Whether the buffer ends with a throw and nothing in it jumps out before. */
function fails(buffer: Buffer): boolean {
  if (buffer.at(-1)?.kind !== "throw") return false;
  let jumps = false;
  for (const instr of buffer)
    forEachInstrDeep(instr, ({ kind }) => (jumps ||= kind === "br.label" || kind === "early.return"));
  return !jumps;
}

/** The instructions of code that ends with a throw. None where a `try` could go on after it. */
export const failingCode = rememberedByFunction((fn: IrFunction): ReadonlySet<IrInstr> => {
  const failing = new Set<IrInstr>();
  let catches = false;
  const visit = (buffer: Buffer): void => {
    if (fails(buffer)) for (const instr of buffer) forEachInstrDeep(instr, (inner) => void failing.add(inner));
    for (const instr of buffer) {
      catches ||= instr.kind === "try";
      nestedBuffers(instr).forEach(visit);
    }
  };
  for (const { instrs } of fn.blocks) visit(instrs);
  return catches ? NO_CODE : failing;
});

/** `fn` with an object of its own, equal to that of `creation`, in each failing buffer that has one of its `uses`. */
export function remadeWhereItFails(
  fn: IrFunction,
  creation: IrInstrClassNew,
  holders: ReadonlySet<IrValueId>,
  uses: readonly IrInstr[],
  registry?: AllocSiteRegistry,
): IrFunction {
  let next = fn.valueCount;
  const fresh = () => asValueId(next++);
  const inline = inlineFieldOf(creation.shape)?.name;
  const isSameObject = (instr: IrInstr): instr is View =>
    isView(instr) || (instr.kind === "class.get" && instr.fieldName === inline);
  const views: View[] = [];
  for (const { instrs } of fn.blocks)
    for (const root of instrs)
      forEachInstrDeep(root, (instr) => void (isSameObject(instr) && holders.has(instr.value) && views.push(instr)));
  const remake = (buffer: Buffer): Buffer => {
    const inside = new Set<IrInstr>();
    for (const instr of buffer) forEachInstrDeep(instr, (inner) => void inside.add(inner));
    if (!uses.some((use) => inside.has(use))) return buffer;
    const reads = creation.shape.fields.map(
      ({ name, type }): IrInstr => ({
        kind: "class.get",
        value: creation.result!,
        fieldName: name,
        result: fresh(),
        resultType: type,
      }),
    );
    const { instrs, object } = equalObject(creation, reads, fresh(), registry);
    const renamed = new Map([[creation.result!, object]]);
    const outside = views.filter((view) => !inside.has(view));
    instrs.push(...viewsAgain(outside, renamed, fresh));
    return [...instrs, ...buffer.map((instr) => renameInstrOperands(instr, renamed))];
  };
  const rewrite = (buffer: Buffer): Buffer =>
    fails(buffer) ? remake(buffer) : mapArray(buffer, (instr) => mapNestedBuffers(instr, rewrite));
  const blocks = mapArray(fn.blocks, (block) => {
    const instrs = rewrite(block.instrs);
    return instrs === block.instrs ? block : { ...block, instrs };
  });
  return { ...fn, blocks, valueCount: next };
}

/**
 * `fn`, which has one block, with a call of itself in the place of code that ends with a throw, for a copy that is to be
 * small. The call comes to the same place as long as nothing that runs before has changed what it finds.
 */
export function failingInACall(fn: IrFunction): IrFunction {
  let next = fn.valueCount;
  let changed = false;
  const changes = changesForOthers();
  const callItself = (): Buffer => {
    const result = fn.resultTypes.length > 0 ? asValueId(next++) : null;
    const nothing = asValueId(next++);
    const args = fn.params.map(({ value }) => value);
    return [
      { kind: "call", target: irUnitFuncRef(fn), args, result, resultType: fn.resultTypes[0] ?? null },
      { kind: "const", value: { kind: "null", ty: EXTERNREF }, result: nothing, resultType: EXTERNREF },
      { kind: "throw", value: nothing, ...NOTHING },
    ];
  };
  const rewrite = (buffer: Buffer): Buffer => {
    if (!changed && buffer.length > 2 && fails(buffer)) return callItself();
    return mapArray(buffer, (instr) => {
      if (fillsCache(instr)) return instr;
      // An earlier pass of a loop has run what comes later in it.
      if (isLoop(instr)) forEachInstrDeep(instr, (inner) => (changed ||= changes(inner)));
      else changed ||= changes(instr);
      return mapNestedBuffers(instr, rewrite);
    });
  };
  const [block] = fn.blocks;
  const instrs = rewrite(block!.instrs);
  return instrs === block!.instrs ? fn : { ...fn, blocks: [{ ...block!, instrs }], valueCount: next };
}

/** Asked for each instruction in order: whether it changes more than objects that the function has just made. */
function changesForOthers(): (instr: IrInstr) => boolean {
  const own = new Set<IrValueId>();
  return (instr) => {
    if ((instr.kind === "class.new" && !instr.target) || (isView(instr) && own.has(instr.value))) {
      own.add(instr.result!);
      return false;
    }
    if (instr.kind === "class.set" && own.has(instr.value)) return false;
    const fx: IrEffects = ownEffectsOf(instr);
    return writesMemory(fx) || fx.control || fx.allSlots;
  };
}
