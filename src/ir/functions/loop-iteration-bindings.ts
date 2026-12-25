// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8490) The `let` head of a `for` statement whose body holds a closure over it (Prepared lane). §14.7.4.4
 * CreatePerIterationEnvironment gives each iteration a copy of the binding, made before the update runs. Here the head
 * keeps its slot, which the condition and the update use, and the body has a binding of its own: the slot's value where
 * nothing but the head writes it, else a cell filled from the slot when the body starts and written back before the
 * update.
 *
 * (#9101) Where a closure in the head itself captures a written name, the slot is not enough: a closure of the update
 * and one of the next condition and body share one copy. `lowerSharedHeadLoop` then gives each iteration new cells, and
 * runs the update first and the condition next inside them.
 */
import { ts } from "../../ts-api.js";
import type { IrLabelId, IrType, IrValueId } from "../nodes.js";
import type { ScopeBinding } from "../from-ast.js";
import { irBool } from "../numeric/boolean-brand.js";
import { isCell } from "./entry-lexical-cells.js";
import { bindLocalAs, mutableCaptureCell, type LaneContext, type CaptureCellContext } from "./closure-captures.js";
import { storeInSlot } from "./entry-lexical-cells.js";
import { onPreparedDynamicLane } from "./function-object-lowering.js";
import { forStatementOf, iterationNames, storageWithin, type LocalDeclaration } from "./shared-bindings.js";

const BOOL = irBool();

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
      writeBacks.push(() => storeInSlot(home, body.builder.emitRefCellGet(cell.value, cell.type.inner), body.builder));
    }
  return { homes, writeBack: () => writeBacks.forEach((write) => write()) };
}

/** A loop frame over the contexts `C` of from-ast. `cond` is lowered outside the frame, `update` advances. */
export interface LoopFrame<C> {
  readonly cond: () => IrValueId;
  /** Bind what one step has in the body's scope, and lower the body. */
  readonly step: (bodyCx: C) => void;
  readonly update?: () => void;
}

interface StepContext {
  readonly scope: Map<string, ScopeBinding>;
  readonly loopLabel?: IrLabelId;
}

/** What `lowerSharedHeadLoop` asks of from-ast. */
export interface SharedHeadHost<C extends StepContext> {
  readonly frame: (loop: LoopFrame<C>) => void;
  readonly update: (expression: ts.Expression, cx: C) => void;
  readonly condition: (expression: ts.Expression, cx: C) => IrValueId;
  readonly body: (statement: ts.Statement, cx: C) => void;
}

/**
 * (#9101) Lower the iterations of `loop` where a closure in its head shares the head's bindings (`sharedStorage`);
 * answers whether one does. The initializer has run in the given context, and a closure made there keeps the cells it
 * bound (§14.7.4.3 step 2 copies them before the first test). The update, the condition and the body that follow one
 * copy of the bindings run in one step; the first has no update.
 */
export function lowerSharedHeadLoop<C extends StepContext>(
  loop: ts.ForStatement,
  { builder, scope, resolver }: CaptureCellContext,
  host: SharedHeadHost<C>,
): boolean {
  if (!onPreparedDynamicLane(resolver)) return false;
  const copyOf = (cell: IrValueId, type: IrType): IrValueId =>
    builder.emitRefCellNew(builder.emitRefCellGet(cell, type), type);
  // The cells that carry the head's values from one iteration to the next.
  const cells = iterationNames(loop).flatMap(({ text: name }) => {
    const binding = scope.get(name);
    return binding && isCell(binding) ? [{ name, binding, kept: copyOf(binding.value, binding.type.inner) }] : [];
  });
  if (cells.length === 0) return false;
  const { incrementor, condition, statement } = loop;
  const flag = (value: number): IrValueId => builder.emitConst({ kind: "i32", value }, BOOL);
  const started = incrementor && builder.declareSlot("__for_started", { kind: "i32" });
  if (started !== undefined) builder.emitSlotWrite(started, flag(0));
  let copies: readonly IrValueId[] = [];
  host.frame({
    cond: () => flag(1),
    step: (cx) => {
      copies = cells.map(({ binding, kept }) => copyOf(kept, binding.type.inner));
      cells.forEach(({ name, binding }, index) => cx.scope.set(name, { ...binding, value: copies[index]! }));
      if (started !== undefined) {
        const then = builder.collectBodyInstrs(() => host.update(incrementor!, cx));
        builder.emitIfStmt({ cond: builder.emitSlotRead(started), then, else: [] });
        builder.emitSlotWrite(started, flag(1));
      }
      if (condition) {
        const goesOn = host.condition(condition, cx);
        const then = builder.collectBodyInstrs(() => builder.emitBrLabel(cx.loopLabel!, "break"));
        builder.emitIfStmt({ cond: builder.emitUnary("i32.eqz", goesOn, BOOL), then, else: [] });
      }
      host.body(statement, cx);
    },
    update: () =>
      cells.forEach(({ binding, kept }, index) =>
        builder.emitRefCellSet(kept, builder.emitRefCellGet(copies[index]!, binding.type.inner)),
      ),
  });
  return true;
}
