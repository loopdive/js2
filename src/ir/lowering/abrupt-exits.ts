// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { BackendEmitter } from "../backend/emitter.js";
import { forEachInstrDeep, type IrInstr, type IrInstrTry, type IrLabelId } from "../nodes.js";
import type { ValType } from "../types.js";

const RETURN = 1;
const FIRST_BRANCH = RETURN + 1;

type LoopExit = { label: IrLabelId; mode: "break" | "continue" };
type CleanupExit = {
  slot: number;
  returns: boolean;
  value: number | undefined;
  branches: LoopExit[];
};
export type ControlFrame =
  | { kind: "break"; label: IrLabelId; iterCloseSlot?: number }
  | { kind: "continue"; label: IrLabelId }
  | {
      kind: "plain";
      iterCloseSlot?: number;
      returnExit?: CleanupExit;
      activeCleanupExit?: CleanupExit;
    };

/** A cleanup boundary owns its pending exit and the evaluated return value. */
export function createAbruptExitLowering<S>(
  emitter: BackendEmitter<S>,
  ctrlStack: ControlFrame[],
  {
    funcName,
    properTail,
    resultType,
    allocScratchLocal,
    emitBufferAsStatements,
    resolveIteratorReturn,
  }: {
    funcName: string;
    properTail: true | undefined;
    resultType: () => ValType;
    allocScratchLocal: (name: string, type: ValType) => number;
    emitBufferAsStatements: (body: readonly IrInstr[], out: S) => void;
    resolveIteratorReturn: () => number;
  },
) {
  const returnTarget = (): number => {
    for (let i = ctrlStack.length - 1; i >= 0; i--) {
      const frame = ctrlStack[i]!;
      if (frame.kind === "plain" && frame.returnExit) return i;
    }
    return -1;
  };
  const emitCleanupExit = (exit: CleanupExit, action: number, out: S): void => {
    const target = ctrlStack.findIndex((frame) => frame.kind === "plain" && frame.returnExit === exit);
    if (target < 0) throw new Error("Missing cleanup target");
    emitter.emitScalarConst("i32", action, out);
    emitter.emitLocalSet(exit.slot, out);
    emitter.emitBr(ctrlStack.length - 1 - target, out);
  };
  const emitReturnExit = (valued: boolean, out: S): void => {
    const target = returnTarget();
    if (target < 0) {
      emitter.emitReturn(out, properTail);
      return;
    }
    const frame = ctrlStack[target]!;
    if (frame.kind !== "plain" || !frame.returnExit) throw new Error("Missing return target");
    const exit = frame.returnExit;
    if (valued) {
      if (exit.value === undefined) {
        const type = resultType();
        const storage: ValType =
          type.kind === "ref"
            ? { kind: "ref_null", typeIdx: type.typeIdx }
            : type.kind === "ref_extern"
              ? { kind: "externref" }
              : type;
        exit.value = allocScratchLocal("$return_value", storage);
      }
      emitter.emitLocalSet(exit.value, out);
    }
    exit.returns = true;
    emitCleanupExit(exit, RETURN, out);
  };
  const emitSavedReturn = (exit: CleanupExit, out: S): void => {
    if (exit.value !== undefined) {
      emitter.emitLocalGet(exit.value, out);
      const type = resultType();
      if (type.kind === "ref" || type.kind === "ref_extern") {
        emitter.pushRaw(out, { op: "object.non_null" }); // pushraw-ok(#7734): refine the saved result to its physical return type
      }
    }
    emitReturnExit(exit.value !== undefined, out);
  };

  // The target label and cleanup scopes both contribute to the Wasm branch depth.
  const resolveBrLabel = (label: IrLabelId, mode: "break" | "continue", out: S): void => {
    for (let i = ctrlStack.length - 1, depth = 0; i >= 0; i--, depth++) {
      const frame = ctrlStack[i]!;
      if (frame.kind === mode && frame.label === label) {
        emitter.emitBr(depth, out);
        return;
      }
      if (frame.kind === "plain" && frame.activeCleanupExit) {
        const exit = frame.activeCleanupExit;
        const existing = exit.branches.findIndex((branch) => branch.label === label && branch.mode === mode);
        if (existing < 0) exit.branches.push({ label, mode });
        emitCleanupExit(exit, existing < 0 ? FIRST_BRANCH + exit.branches.length - 1 : FIRST_BRANCH + existing, out);
        return;
      }
      // #2952 slice 3 — crossing OUT of a forof.iter loop: close its
      // iterator before the br (IteratorClose §14.7.5.7 — the loop's own
      // close call sits past the frame this br skips over). Scan order
      // gives the innermost cleanup precedence, including finally regions.
      if (frame.kind !== "continue" && frame.iterCloseSlot !== undefined) {
        emitter.emitLocalGet(frame.iterCloseSlot, out);
        // Frames with iterCloseSlot exist only under backends whose
        // legality admits forof.iter (same raw-call emission iter.return uses).
        // pushraw-ok(#2952): plain call op, mirrors the iter.return arm
        emitter.pushRaw(out, {
          op: "call",
          funcIdx: resolveIteratorReturn(),
        });
      }
    }
    throw new Error(`ir/lower: br.label(${label as number}, ${mode}) has no enclosing frame in ${funcName}`);
  };

  const createCleanupExit = (instr: IrInstrTry): CleanupExit | undefined => {
    if (!instr.finallyBody) return undefined;
    let mayExit = false;
    for (const body of [instr.body, instr.catchClause?.body ?? []]) {
      for (const item of body) {
        forEachInstrDeep(item, (candidate) => {
          if (candidate.kind === "early.return" || candidate.kind === "br.label") mayExit = true;
        });
      }
    }
    if (!mayExit) return undefined;
    return {
      slot: allocScratchLocal("$finally_completion", { kind: "i32" }),
      returns: false,
      value: undefined,
      branches: [],
    };
  };

  const emitCompletionDispatch = (exit: CleanupExit, out: S): void => {
    const dispatch = (action: number, emit: (sink: S) => void): void => {
      const body = emitter.newSink();
      ctrlStack.push({ kind: "plain" });
      emit(body);
      ctrlStack.pop();
      emitter.emitLocalGet(exit.slot, out);
      emitter.emitScalarConst("i32", action, out);
      emitter.emitBinary("i32.eq", out);
      emitter.emitIf({ kind: "empty" }, body, emitter.newSink(), out);
    };
    if (exit.returns) dispatch(RETURN, (sink) => emitSavedReturn(exit, sink));
    exit.branches.forEach(({ label, mode }, index) =>
      dispatch(FIRST_BRANCH + index, (sink) => resolveBrLabel(label, mode, sink)),
    );
  };
  const emitTry = (instr: IrInstrTry, tagIdx: number, slotWasmIdx: (slot: number) => number, out: S): void => {
    // A branch or return leaves the protected Wasm try before cleanup.
    // The try's own catch must never see a throw from that cleanup.
    const returnExit = createCleanupExit(instr);
    const returnFrame: Extract<ControlFrame, { kind: "plain" }> = {
      kind: "plain",
      returnExit,
    };
    if (returnExit) ctrlStack.push(returnFrame);
    const emitOwnFinally = (target: S): void => {
      returnFrame.returnExit = undefined;
      emitBufferAsStatements(instr.finallyBody!, target);
      returnFrame.returnExit = returnExit;
    };
    const tryFrame: Extract<ControlFrame, { kind: "plain" }> = {
      kind: "plain",
      activeCleanupExit: returnExit,
    };
    ctrlStack.push(tryFrame);

    const tryBody = emitter.newSink();
    emitBufferAsStatements(instr.body, tryBody);
    tryFrame.activeCleanupExit = undefined;

    // Catch handlers.
    const catches: { tagIdx: number; body: S }[] = [];
    let catchAll: S | undefined;

    if (instr.catchClause) {
      const catchBody = emitter.newSink();
      // Bind payload (or drop). Slot index === -1 means no binding.
      if (instr.catchClause.payloadSlot >= 0) {
        emitter.emitLocalSet(slotWasmIdx(instr.catchClause.payloadSlot), catchBody);
      } else {
        emitter.emitDrop(catchBody);
      }
      if (instr.finallyBody) {
        // A throw by the source catch still runs its owning finally.
        const innerFrame: Extract<ControlFrame, { kind: "plain" }> = {
          ...tryFrame,
          activeCleanupExit: returnExit,
        };
        ctrlStack.push(innerFrame);
        const innerBody = emitter.newSink();
        emitBufferAsStatements(instr.catchClause.body, innerBody);
        innerFrame.activeCleanupExit = undefined;
        const innerCatchAll = emitter.newSink();
        emitOwnFinally(innerCatchAll);
        emitter.emitRethrow(0, innerCatchAll);
        ctrlStack.pop();
        emitter.emitTry({ kind: "empty" }, innerBody, [], innerCatchAll, catchBody);
      } else {
        emitBufferAsStatements(instr.catchClause.body, catchBody);
      }
      catches.push({ tagIdx, body: catchBody });
    }

    if (instr.finallyBody) {
      // A foreign exception bypasses the source catch, but still runs finally.
      const ca = emitter.newSink();
      emitOwnFinally(ca);
      emitter.emitRethrow(0, ca);
      catchAll = ca;
    }

    ctrlStack.pop(); // tryFrame

    // #1584 (a4): the structured try routes through the trait.
    const protectedBody = returnExit ? emitter.newSink() : out;
    emitter.emitTry({ kind: "empty" }, tryBody, catches, catchAll, protectedBody);
    if (returnExit) {
      ctrlStack.pop(); // return frame
      emitter.emitScalarConst("i32", 0, out);
      emitter.emitLocalSet(returnExit.slot, out);
      emitter.emitBlock({ kind: "empty" }, protectedBody, out);
    }
    // Normal completion and a pending branch or return share this cleanup
    // outside this try, so its catch cannot intercept an exception it throws.
    if (instr.finallyBody) emitBufferAsStatements(instr.finallyBody, out);
    if (returnExit) emitCompletionDispatch(returnExit, out);
  };

  return { emitReturnExit, resolveBrLabel, emitTry };
}
