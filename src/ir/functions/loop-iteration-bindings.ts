// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8490) The `let` head of a `for` statement whose body holds a closure over it (Prepared lane). §14.7.4.4
 * CreatePerIterationEnvironment gives each iteration a copy of the binding, made before the update runs. Here the head
 * keeps its slot, which the condition and the update use, and the body has a binding of its own: the slot's value where
 * nothing but the head writes it, else a cell filled from the slot when the body starts and written back before the
 * update.
 *
 * (#9101) Where a closure in the head itself captures a written name, the slot is not enough: a closure of the update
 * and one of the next condition and body share one copy. `bindSharedHead` then gives each iteration new cells, and the
 * loop runs the update first and the condition next inside them (`lowerSharedHeadLoop` in from-ast).
 */
import { ts } from "../../ts-api.js";
import type { IrType, IrValueId } from "../nodes.js";
import type { ScopeBinding } from "../from-ast.js";
import { isCell } from "./entry-lexical-cells.js";
import { bindLocalAs, mutableCaptureCell, type LaneContext, type CaptureCellContext } from "./closure-captures.js";
import { onPreparedDynamicLane } from "./function-object-lowering.js";
import { forStatementOf, iterationNames, storageWithin, type LocalDeclaration } from "./shared-bindings.js";

type SlotBinding = Extract<ScopeBinding, { kind: "slot" }>;

/** How the body of `loop` stores the head's `name`: a cell only where the body itself writes it. */
function iterationStorage(loop: ts.ForStatement, name: ts.Identifier, { checker, resolver }: LaneContext) {
  const symbol = checker?.getSymbolAtLocation(name);
  return symbol && storageWithin(loop.statement, symbol, checker!, resolver);
}

/** Whether `declaration`'s binding lives in a cell of each iteration, whose value any function may have written. */
export function writtenByIteration({ name }: LocalDeclaration, cx: LaneContext): boolean {
  const loop = cx.checker && onPreparedDynamicLane(cx.resolver) ? forStatementOf(name) : undefined;
  return (
    loop !== undefined &&
    iterationNames(loop).some((head) => head === name && iterationStorage(loop, head, cx) === "cell")
  );
}

/** The body's bindings of one iteration. */
export interface IterationBindings {
  /** The head's own bindings of the names the body rebound. */
  readonly homes: ReadonlyMap<string, SlotBinding>;
  /** Write the cells back to the head, before the update. */
  readonly writeBack: () => void;
}

/** Bind the head's shared names for one iteration, at the start of the body. */
export function bindIteration(
  loop: ts.ForStatement,
  body: CaptureCellContext & LaneContext,
  readSlot: (slot: SlotBinding) => IrValueId,
): IterationBindings {
  const homes = new Map<string, SlotBinding>();
  const writeBacks: (() => void)[] = [];
  if (body.checker && onPreparedDynamicLane(body.resolver))
    for (const head of iterationNames(loop)) {
      const storage = iterationStorage(loop, head, body);
      const [name, home] = [head.text, body.scope.get(head.text)];
      // A head name nobody writes is bound to its value, which every iteration shares.
      if (storage === undefined || home?.kind !== "slot") continue;
      homes.set(name, home);
      bindLocalAs(storage, name, readSlot(home), body);
      if (storage !== "cell") continue;
      const cell = mutableCaptureCell(name, "body-shape-rejected", body);
      writeBacks.push(() =>
        body.builder.emitSlotWrite(home.slotIndex, body.builder.emitRefCellGet(cell.value, cell.type.inner)),
      );
    }
  return { homes, writeBack: () => writeBacks.forEach((write) => write()) };
}

/** What one iteration of a loop whose head closures share does with the head's cells. */
export interface SharedHead {
  /** Copy the values the last iteration left into new cells, which `iteration` binds. */
  readonly copyInto: (iteration: Pick<CaptureCellContext, "scope">) => void;
  /** Keep the values of the cells `copyInto` made. */
  readonly keep: () => void;
}

/**
 * The cells that carry the head's values from one iteration to the next, or `undefined` where no closure in the head
 * shares any (`sharedStorage`). The initializer has run in `cx`, and a closure made there keeps the cells it bound
 * (§14.7.4.3 step 2 copies them before the first test).
 */
export function bindSharedHead(
  loop: ts.ForStatement,
  { builder, scope, resolver }: CaptureCellContext,
): SharedHead | undefined {
  if (!onPreparedDynamicLane(resolver)) return undefined;
  const copyOf = (cell: IrValueId, type: IrType): IrValueId =>
    builder.emitRefCellNew(builder.emitRefCellGet(cell, type), type);
  const cells = iterationNames(loop).flatMap(({ text: name }) => {
    const binding = scope.get(name);
    return binding && isCell(binding) ? [{ name, binding, kept: copyOf(binding.value, binding.type.inner) }] : [];
  });
  if (cells.length === 0) return undefined;
  let copies: readonly IrValueId[] = [];
  return {
    copyInto: (iteration) => {
      copies = cells.map(({ name, binding, kept }) => {
        const value = copyOf(kept, binding.type.inner);
        iteration.scope.set(name, { ...binding, value });
        return value;
      });
    },
    keep: () =>
      cells.forEach(({ binding, kept }, index) =>
        builder.emitRefCellSet(kept, builder.emitRefCellGet(copies[index]!, binding.type.inner)),
      ),
  };
}
