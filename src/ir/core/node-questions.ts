// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What several passes ask about an instruction or a function. */
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { IrClassId } from "../../shared/contracts/ir-identity.js";
import { bufferFields } from "./instruction-fields.js";
import { KIND_QUESTIONS } from "./intrinsics.js";
import {
  forEachInstrDeep,
  forEachNestedBuffer,
  type IrBranch,
  type IrFunction,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrCall,
  type IrInstrCoerceFromExternref,
  type IrInstrCoerceToExternref,
  type IrInstrIf,
  type IrInstrIfStmt,
  type IrInstrStringConcat,
  type IrTerminator,
  type IrValueId,
} from "./nodes.js";
import {
  closureSignatureEquals,
  irTypeEquals,
  type IrClassShape,
  type IrClosureSignature,
  type IrType,
} from "./types.js";

/** Whether an instance of `shape` is one of the class, too. */
export const isA = (shape: IrClassShape | undefined, classId: IrClassId): boolean =>
  shape !== undefined && (shape.classId === classId || isA(shape.parent, classId));

/** Whether it makes a reference of another type to the same object. */
export const isView = (instr: IrInstr | undefined): instr is IrInstrCoerceToExternref | IrInstrCoerceFromExternref =>
  instr?.kind === "coerce.to_externref" || instr?.kind === "coerce.from_externref";

/** A lifted call includes the closure itself before the declared arguments. */
export function matchesLiftedSignature(target: IrFunction, signature: IrClosureSignature): boolean {
  const self = target.params[0]?.type;
  return (
    self?.kind === "closure" &&
    closureSignatureEquals(self.signature, signature) &&
    target.params.length === signature.params.length + 1 &&
    signature.params.every((p, k) => irTypeEquals(p, target.params[k + 1]!.type)) &&
    target.resultTypes.length === 1 &&
    signature.returnType !== null &&
    irTypeEquals(target.resultTypes[0]!, signature.returnType)
  );
}

/** The call that gives a new function its properties. */
export function initializesFunction(instr: IrInstr): boolean {
  const name = calledIntrinsic(instr);
  return name === "js.object.init-source-function" || name === "js.object.init-function";
}

/** A unit call whose arguments and target need no method dispatch. */
export function isDirectUnitCall(
  op: IrInstr | undefined,
): op is IrInstrCall & { readonly target: { readonly binding: { readonly kind: "unit" } } } {
  return (
    op?.kind === "call" &&
    op.target.binding.kind === "unit" &&
    op.sharedMethodArity === undefined &&
    op.prototypeMethod === undefined
  );
}

/** The symbol of an intrinsic-bound call. */
export function calledIntrinsic(instr: IrInstr): string | undefined {
  return instr.kind === "call" && instr.target.binding.kind === "intrinsic" ? instr.target.binding.symbol : undefined;
}

/** A concatenation that may be replaced before a backend takes ownership of it. */
export function immutableConcat(instr: IrInstr | undefined): instr is IrInstrStringConcat {
  return (
    instr?.kind === "string.concat" && (instr.concatMode ?? "immutable") === "immutable" && instr.provider === undefined
  );
}

/** The single operand of an intrinsic that has no provider yet. */
export const intrinsicInput = (i: IrInstr | undefined, id: string) =>
  i?.kind === "intrinsic" && i.id === id && !i.provider && i.args.length === 1 ? i.args[0] : undefined;

/** An ordinary data descriptor with every attribute present and enabled. */
export function isFullDataWord(source: IrInstr | undefined): boolean {
  return source?.kind === "const" && source.value.kind === "f64" && source.value.value === FULL_DATA_DESCRIPTOR;
}

/** A literal, possibly held in a carrier. Diagnostic text can change independently of the function (#9555). */
export function literalStringText(i: IrInstr | undefined, defs?: Pick<ReadonlyMap<IrValueId, IrInstr>, "get">) {
  const value = i?.kind === "coerce.to_externref" ? defs?.get(i.value) : i;
  return value?.kind === "string.const" && !value.message ? value.value : undefined;
}

export function isEmptyString(i: IrInstr | undefined, defs: Pick<ReadonlyMap<IrValueId, IrInstr>, "get">) {
  return literalStringText(i, defs) === "";
}

/** Whether it asks of what kind a value is, which is no for an ordinary object. */
export const isKindQuestion = (instr: IrInstr): boolean =>
  (instr.kind === "unary" && instr.op === "ref.is_null") ||
  (instr.kind === "intrinsic" && KIND_QUESTIONS.has(instr.id));

/** What a question about a value answers for a function object. */
export function answerForFunction(instr: IrInstr): 0 | 1 | undefined {
  if (instr.kind === "intrinsic" && (instr.id === "js.value.is_function" || instr.id === "js.value.to_boolean"))
    return 1;
  return isKindQuestion(instr) ? 0 : undefined;
}

/** (#10696) Whether nobody sees what its arms do, but for the answer. */
export const fillsCache = (instr: IrInstr): boolean => instr.kind === "if" && instr.fillsCache === true;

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

/** Every instruction of a function: nested ones and those of its semantic async states included. */
export function forEachBodyInstruction(fn: IrFunction, visit: (instruction: IrInstr) => void): void {
  for (const block of fn.blocks) for (const root of block.instrs) forEachInstrDeep(root, visit);
  for (const state of fn.asyncPlan?.states ?? []) for (const root of state.body) forEachInstrDeep(root, visit);
}

/** Visits each loop that is in no other one. */
export function forEachLoop(fn: IrFunction, visit: (loop: IrInstr) => void): void {
  const walk = (instr: IrInstr): void => {
    if (isLoop(instr)) visit(instr);
    else forEachNestedBuffer(instr, (buffer) => buffer.forEach(walk));
  };
  for (const { instrs } of fn.blocks) instrs.forEach(walk);
}

/** The instructions that a loop of `fn` runs again. */
export function forEachInLoops(fn: IrFunction, visit: (instruction: IrInstr) => void): void {
  forEachLoop(fn, (loop) =>
    forEachNestedBuffer(loop, (buffer) => buffer.forEach((nested) => forEachInstrDeep(nested, visit))),
  );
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

/** The value projected as a string after its type test, with only a literal on the other arm. */
export function guardedStringInput(test: IrInstr, cast: IrInstrIf) {
  const input = intrinsicInput(test, "js.value.is_string");
  if (input === undefined || cast.cond !== test.result || cast.then.length !== 1 || cast.else.length !== 1) return;
  const [yes] = cast.then;
  const [no] = cast.else;
  if (
    intrinsicInput(yes, "js.value.as_string") === input &&
    yes?.result === cast.thenValue &&
    no?.kind === "string.const" &&
    no.result === cast.elseValue
  )
    return input;
}

/** Whether `holds` for the instruction or one inside of it. */
export function someInstr(root: IrInstr, holds: (instr: IrInstr) => boolean): boolean {
  let found = false;
  forEachInstrDeep(root, (instr) => (found ||= holds(instr)));
  return found;
}
