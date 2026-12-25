// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9614) A local that holds an f64 although an i32 says the same: one that is read only as an index, and one that gets
// nothing but small constants, such as the length of a character.
import { i32Const as n, localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { rewriteChildren, walkChildren } from "../../../wasm/model/instruction-walk.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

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
  if (op.op === "f64.const") return n(op.value);
  if (op.op !== "if") throw new Error("Not a choice of constants");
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

/** The f64 locals of `fn` that an i32 can replace. */
function integerCandidates(fn: WasmFunction<NeutralInstr>, params: number) {
  const f64s = new Set(fn.locals.flatMap(({ type }, i) => (type.kind === "f64" ? [params + i] : [])));
  const indices = new Set(f64s);
  const choices = new Set(f64s);
  const visits = new Map<Ops, number>();
  const exclude = (local: number) => {
    indices.delete(local);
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
      if (op.op === "local.get" && ops[i + 1]?.op !== "i32.trunc_sat_f64_s") indices.delete(op.index);
      walkChildren(op, (child) => visit(child, targetOf(ops, i, target)));
    }
  };
  if (f64s.size) visit(fn.body, undefined);
  return { indices, choices };
}

/** `choices` are the locals that hold one of some small constants, now as an i32. */
export function integerLocals(
  fn: WasmFunction<NeutralInstr>,
  params: number,
): { readonly fn: WasmFunction<NeutralInstr>; readonly choices: ReadonlySet<number> } {
  const { indices, choices } = integerCandidates(fn, params);
  if (!indices.size && !choices.size) return { fn, choices };
  const isInteger = (local: number) => indices.has(local) || choices.has(local);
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
      else if (op.op === "local.set" && indices.has(op.index)) out.push({ op: "i32.trunc_sat_f64_s" }, op);
      else if (op.op === "local.get" && isInteger(op.index)) {
        out.push(get(op.index));
        if (ops[i + 1]?.op === "i32.trunc_sat_f64_s") i++;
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
