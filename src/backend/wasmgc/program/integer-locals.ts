// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9614, #9673) A local that holds an f64 although an i32 says the same: one that is read only as an index or only by bitwise
// operations, and one that gets nothing but small constants, such as the length of a character.
import { i32Const as n, localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { int32CoercionEnd } from "../lowering/wasm-int32-coercion.js";
import { rewriteChildren, walkChildren, walkInstructionDag, withBody } from "../../../wasm/model/instruction-walk.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { seek } from "../../../wasm/physical/code-columns.js";
import { projectionRewriter } from "./closed-projection.js";
import { readsLocal } from "./operand-start.js";

const WRITES = seek(["local.set"]);

type Ops = readonly NeutralInstr[];

/** The sum of a small integer and a constant stays far within an i32. */
export const MAX_CONSTANT = 0x3fffffff;

export const isSmallConstant = (op: NeutralInstr | undefined): op is Extract<NeutralInstr, { op: "f64.const" }> =>
  op?.op === "f64.const" &&
  !Object.is(op.value, -0) &&
  Number.isInteger(op.value) &&
  Math.abs(op.value) <= MAX_CONSTANT;

const isF64 = (op: Extract<NeutralInstr, { op: "if" }>) =>
  op.blockType.kind === "val" && op.blockType.type.kind === "f64";

/** Whether an f64 is one of some small constants. */
const isChoice = (op: NeutralInstr | undefined): boolean =>
  isSmallConstant(op) || (op?.op === "if" && isF64(op) && isChoice(op.then.at(-1)) && isChoice(op.else?.at(-1)));

/** The same choice as an i32. */
function asInteger(op: NeutralInstr): NeutralInstr {
  if (op.op !== "if") return n((op as Extract<NeutralInstr, { op: "f64.const" }>).value);
  const arm = (ops: Ops) => [...ops.slice(0, -1), asInteger(ops.at(-1)!)];
  return { ...op, blockType: { kind: "val", type: { kind: "i32" } }, then: arm(op.then), else: arm(op.else!) };
}

/** `local.set x; local.get x` at the end of an arm whose value goes to `x`: the pair does nothing. */
const isIdlePair = (ops: Ops, i: number, target: number | undefined): boolean => {
  const [write, read] = [ops[i], ops[i + 1]];
  return (
    i === ops.length - 2 &&
    write?.op === "local.set" &&
    read?.op === "local.get" &&
    write.index === target &&
    read.index === target
  );
};

/** The local that the value of the arms of `ops[i]` goes to. */
function targetOf(ops: Ops, i: number, target: number | undefined): number | undefined {
  const next = ops[i + 1];
  if (ops[i]!.op !== "if") return;
  return next ? (next.op === "local.set" ? next.index : undefined) : target;
}

/** What turns the f64 before `start` into an i32: an index, or the operand of a bitwise operation. */
export function conversionAt(ops: Ops, start: number): Ops | undefined {
  if (ops[start]?.op === "i32.trunc_sat_f64_s") return ops.slice(start, start + 1);
  const end = int32CoercionEnd(ops, start);
  return end === undefined ? undefined : ops.slice(start, end + 1);
}

/** The f64 locals of `fn` that an i32 can replace. */
function integerCandidates(fn: WasmFunction<NeutralInstr>, params: number) {
  const f64s = new Set(fn.locals.flatMap(({ type }, i) => (type.kind === "f64" ? [params + i] : [])));
  /** The conversion that all reads of a local go through. */
  const conversions = new Map<number, Ops>();
  const converted = new Set(f64s);
  const choices = new Set(f64s);
  const visits = new Map<Ops, number>();
  const exclude = (local: number) => {
    converted.delete(local);
    choices.delete(local);
  };
  const visit = (ops: Ops, target: number | undefined): void => {
    // A body in two places can have two targets.
    const before = visits.get(ops) ?? 0;
    if (before > 1) return;
    visits.set(ops, before + 1);
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]!;
      if (!before && isIdlePair(ops, i, target)) break;
      if (op.op === "local.tee" || (before && (op.op === "local.get" || op.op === "local.set"))) exclude(op.index);
      if (op.op === "local.set" && !isChoice(ops[i - 1])) choices.delete(op.index);
      if (op.op === "local.get" && converted.has(op.index)) {
        const conversion = conversionAt(ops, i + 1);
        const known = conversions.get(op.index);
        if (conversion && (!known || known[0]!.op === conversion[0]!.op)) conversions.set(op.index, conversion);
        else converted.delete(op.index);
      }
      walkChildren(op, (child) => visit(child, targetOf(ops, i, target)));
    }
  };
  if (f64s.size) visit(fn.body, undefined);
  for (const local of conversions.keys()) if (!converted.has(local) || choices.has(local)) conversions.delete(local);
  return { conversions, choices };
}

/** `fn` without the f64 locals that only pass a value on: `local.set x; local.get x`, with no other read of `x`. */
function withoutRelays(fn: WasmFunction<NeutralInstr>, params: number): WasmFunction<NeutralInstr> {
  const reads = new Map<number, number>();
  walkInstructionDag(fn.body, (op) => {
    if (op.op === "local.get" && fn.locals[op.index - params]?.type.kind === "f64")
      reads.set(op.index, (reads.get(op.index) ?? 0) + 1);
  });
  const isRelay = (write: NeutralInstr | undefined, read: NeutralInstr | undefined) =>
    write?.op === "local.set" && readsLocal(read, write.index) && reads.get(write.index) === 1;
  const rewrite = projectionRewriter(WRITES, (ops, child) =>
    ops.flatMap((op, i) => (isRelay(op, ops[i + 1]) || isRelay(ops[i - 1], op) ? [] : [rewriteChildren(op, child)])),
  );
  return withBody(fn, rewrite(fn.body));
}

/** `choices` are the locals that hold one of some small constants, now as an i32. */
export function integerLocals(
  source: WasmFunction<NeutralInstr>,
  params: number,
): { readonly fn: WasmFunction<NeutralInstr>; readonly choices: ReadonlySet<number> } {
  const fn = withoutRelays(source, params);
  const { conversions, choices } = integerCandidates(fn, params);
  if (!conversions.size && !choices.size) return { fn, choices };
  const isInteger = (local: number) => conversions.has(local) || choices.has(local);
  const memo = new Map<Ops, NeutralInstr[]>();
  const rewrite = (ops: NeutralInstr[], target: number | undefined): NeutralInstr[] => {
    const known = memo.get(ops);
    if (known) return known;
    const out: NeutralInstr[] = [];
    memo.set(ops, out);
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]!;
      if (isIdlePair(ops, i, target) && isInteger(target!)) break;
      if (op.op === "local.set" && choices.has(op.index)) out.push(asInteger(out.pop()!), op);
      else if (op.op === "local.set" && conversions.has(op.index)) out.push(...conversions.get(op.index)!, op);
      else if (op.op === "local.get" && isInteger(op.index)) {
        out.push(get(op.index));
        const conversion = conversionAt(ops, i + 1);
        if (conversion) i += conversion.length;
        else out.push({ op: "f64.convert_i32_s" });
      } else out.push(rewriteChildren(op, (child) => rewrite(child, targetOf(ops, i, target))));
    }
    return out;
  };
  const locals = fn.locals.map((local, i) =>
    isInteger(params + i) ? { ...local, type: { kind: "i32" } as const } : local,
  );
  return { fn: { ...fn, locals, body: rewrite(fn.body, undefined) }, choices };
}
