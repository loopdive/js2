// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8490) The `let` head of a `for` statement whose body holds a closure over it (Prepared lane). §14.7.4.4
 * CreatePerIterationEnvironment gives each iteration a copy of the binding, made before the update runs. Here the head
 * keeps its slot, which the condition and the update use, and the body has a binding of its own: the slot's value where
 * nothing but the head writes it, else a cell filled from the slot when the body starts and written back before the
 * update. A closure in the head itself would share the binding of one environment; it finds the slot, which no closure
 * captures, and is refused.
 */
import { ts } from "../../ts-api.js";
import type { IrValueId } from "../nodes.js";
import type { ScopeBinding } from "../from-ast.js";
import { patternLeaves } from "../bindings/binding-pattern-plan.js";
import { bindLocalAs, mutableCaptureCell, type LaneContext, type CaptureCellContext } from "./closure-captures.js";
import { storeInSlot } from "./entry-lexical-cells.js";
import { onPreparedDynamicLane } from "./function-object-lowering.js";
import { forStatementOf, storageWithin, type LocalDeclaration } from "./shared-bindings.js";

type SlotBinding = Extract<ScopeBinding, { kind: "slot" }>;

/** How the body of `loop` stores the head's `name`: a cell only where the body itself writes it. */
function iterationStorage(loop: ts.ForStatement, name: ts.Identifier, { checker, resolver }: LaneContext) {
  const symbol = checker?.getSymbolAtLocation(name);
  return symbol && storageWithin(loop.statement, symbol, checker!, resolver);
}

function headNames(loop: ts.ForStatement): readonly ts.Identifier[] {
  const list = loop.initializer;
  if (list === undefined || !ts.isVariableDeclarationList(list) || !(list.flags & ts.NodeFlags.Let)) return [];
  return list.declarations.flatMap(({ name }) =>
    ts.isIdentifier(name) ? [name] : [...patternLeaves(name)].map((leaf) => leaf.name),
  );
}

/** Whether `declaration`'s binding lives in a cell of each iteration, whose value any function may have written. */
export function writtenByIteration({ name }: LocalDeclaration, cx: LaneContext): boolean {
  const loop = cx.checker && onPreparedDynamicLane(cx.resolver) ? forStatementOf(name) : undefined;
  return (
    loop !== undefined && headNames(loop).some((head) => head === name && iterationStorage(loop, head, cx) === "cell")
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
    for (const head of headNames(loop)) {
      const storage = iterationStorage(loop, head, body);
      const [name, home] = [head.text, body.scope.get(head.text)];
      // A head name nobody writes is bound to its value, which every iteration shares.
      if (storage === undefined || home?.kind !== "slot") continue;
      homes.set(name, home);
      bindLocalAs(storage, name, readSlot(home), body);
      if (storage !== "cell") continue;
      const cell = mutableCaptureCell(name, "body-shape-rejected", body);
      writeBacks.push(() => storeInSlot(home, body.builder.emitRefCellGet(cell.value, cell.type.inner), body.builder));
    }
  return { homes, writeBack: () => writeBacks.forEach((write) => write()) };
}
