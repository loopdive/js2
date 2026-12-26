// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What several passes ask about an instruction or a function. */
import { bufferFields } from "./instruction-fields.js";
import {
  forEachInstrDeep,
  type IrBranch,
  type IrFunction,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrIf,
  type IrInstrIfStmt,
  type IrTerminator,
} from "./nodes.js";
import type { IrType } from "./types.js";

/** The symbol of an intrinsic-bound call. */
export function calledIntrinsic(instr: IrInstr): string | undefined {
  return instr.kind === "call" && instr.target.binding.kind === "intrinsic" ? instr.target.binding.symbol : undefined;
}

/** Whether an instruction of its kind runs instructions of its own. */
export function hasNestedBuffers(instr: IrInstr): boolean {
  return bufferFields(instr.kind).length > 0;
}

/** Whether what is nested in the instruction can run more than once. */
export function isLoop({ kind }: IrInstr): boolean {
  return kind === "while.loop" || kind === "for.loop" || kind.startsWith("forof.");
}

/** A generator or an async function: it may stop and go on later, and its locals live in its frame. */
export function suspendsFunction(fn: IrFunction): boolean {
  return fn.asyncPlan !== undefined || fn.generatorBufferSlot !== undefined || (fn.funcKind ?? "regular") !== "regular";
}

/** The instructions that a function starts with in each of its blocks and of its semantic async states. */
export const buffersOf = ({ blocks, asyncPlan }: IrFunction): readonly (readonly IrInstr[])[] => [
  ...blocks.map(({ instrs }) => instrs),
  ...(asyncPlan?.states.map(({ body }) => body) ?? []),
];

/** Every instruction of a function: nested ones and those of its semantic async states included. */
export function forEachBodyInstruction(fn: IrFunction, visit: (instruction: IrInstr) => void): void {
  for (const buffer of buffersOf(fn)) for (const root of buffer) forEachInstrDeep(root, visit);
}

/** Where a block goes on. */
export function successorsOf(terminator: IrTerminator): readonly IrBranch[] {
  if (terminator.kind === "br") return [terminator.branch];
  return terminator.kind === "br_if" ? [terminator.ifTrue, terminator.ifFalse] : [];
}

/** The type of a value of unknown kind that no declared type comes with. */
export const isPlainCarrier = (t: IrType | null | undefined) =>
  t?.kind === "val" && t.val.kind === "externref" && !t.typeRef;

/** A pass can append to an arm. A labeled exit must stay the last instruction of its own. */
export const endsInLabeledExit = (i: IrInstrIf) =>
  i.then.at(-1)?.kind === "br.label" || i.else.at(-1)?.kind === "br.label";

export const isBranch = (instr: IrInstr): instr is IrInstrIf | IrInstrIfStmt =>
  instr.kind === "if" || instr.kind === "if.stmt";

export const isComparison = (instr: IrInstr): instr is IrInstrBinary =>
  instr.kind === "binary" && /\.(eq|ne|[lg][te])(_[su])?$/.test(instr.op);
