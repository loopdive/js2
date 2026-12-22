// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8490) The `let` head of a `for` statement whose body holds a closure over it (Prepared lane). §14.7.4.4
 * CreatePerIterationEnvironment gives each iteration a copy of the binding, made before the update runs. Here the head
 * keeps its slot, which the condition and the update use, and the body has a binding of its own: the slot's value where
 * nothing but the head writes it, else a cell filled from the slot when the body starts and written back before the
 * update. A closure in the head itself would share the binding of one environment, so its name keeps only the slot,
 * which no closure captures.
 */
import { ts } from "../../ts-api.js";
import { hasDynamicScope, identifierValueSymbol, isLexicalBindingWrite } from "../../shared/binding-writes.js";
import type { IrValueId } from "../nodes.js";
import type { ScopeBinding } from "../from-ast.js";
import { patternLeaves } from "../bindings/binding-pattern-plan.js";
import { bindLocalAs, mutableCaptureCell, type LaneContext, type CaptureCellContext } from "./closure-captures.js";
import { onPreparedDynamicLane } from "./function-object-lowering.js";
import { forStatementOf, runsLater, type LocalDeclaration, type SharedStorage } from "./shared-bindings.js";

type SlotBinding = Extract<ScopeBinding, { kind: "slot" }>;

const analysed = new WeakMap<ts.ForStatement, ReadonlyMap<string, SharedStorage>>();

/** How each name of `loop`'s head that only closures in the body share is stored in the body. */
function iterationStorage(loop: ts.ForStatement, checker: ts.TypeChecker): ReadonlyMap<string, SharedStorage> {
  const known = analysed.get(loop);
  if (known !== undefined) return known;
  const symbols = new Map(headNames(loop).map((name) => [checker.getSymbolAtLocation(name), name.text]));
  const [shared, written, inHead] = [new Set<string>(), new Set<string>(), new Set<string>()];
  const visit = (node: ts.Node, inBody: boolean, nested: boolean): void => {
    const name = ts.isIdentifier(node) ? symbols.get(identifierValueSymbol(checker, node)) : undefined;
    if (name !== undefined) {
      if (nested) (inBody ? shared : inHead).add(name);
      if (inBody && isLexicalBindingWrite(node as ts.Identifier)) written.add(name);
    }
    ts.forEachChild(node, (part) => visit(part, inBody || node === loop.statement, nested || runsLater(part, node)));
  };
  if (symbols.size > 0) ts.forEachChild(loop, (part) => visit(part, part === loop.statement, false));
  const mayWriteAny = hasDynamicScope(loop);
  const storage = new Map(
    [...shared]
      .filter((name) => !inHead.has(name))
      .map((name) => [name, mayWriteAny || written.has(name) ? "cell" : "copy"] as const),
  );
  analysed.set(loop, storage);
  return storage;
}

function headNames(loop: ts.ForStatement): readonly ts.Identifier[] {
  const list = loop.initializer;
  if (list === undefined || !ts.isVariableDeclarationList(list) || !(list.flags & ts.NodeFlags.Let)) return [];
  return list.declarations.flatMap(({ name }) =>
    ts.isIdentifier(name) ? [name] : [...patternLeaves(name)].map((leaf) => leaf.name),
  );
}

/** Whether `declaration`'s binding lives in a cell of each iteration, whose value any function may have written. */
export const writtenByIteration = (declaration: LocalDeclaration, cx: LaneContext): boolean => {
  const loop = cx.checker && onPreparedDynamicLane(cx.resolver) ? forStatementOf(declaration) : undefined;
  return (
    loop !== undefined &&
    ts.isIdentifier(declaration.name) &&
    iterationStorage(loop, cx.checker!).get(declaration.name.text) === "cell"
  );
};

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
    for (const [name, storage] of iterationStorage(loop, body.checker)) {
      const home = body.scope.get(name);
      // A head name nobody writes is bound to its value, which every iteration shares.
      if (home?.kind !== "slot") continue;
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
