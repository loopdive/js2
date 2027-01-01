// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { blockUses } from "../analysis/function-uses.js";
import { initializesFunction, suspendsFunction } from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrValueId } from "../nodes.js";

/** Only move an entire group, including writes that tie recursive functions together.
 * Stop at the last allocation or private write. A subsequent literal may feed the test. */
function declarationEnd(code: readonly IrInstr[], start: number): number {
  const cells = new Set<IrValueId>();
  const functions = new Set<IrValueId>();
  const literals = new Set<IrValueId>();
  let end = start;
  for (let at = start; at < code.length; at++) {
    const i = code[at]!;
    if (i.kind === "closure.new") {
      if (i.hostOneShot || i.domCallbackAuthority || i.prototypeMethod !== undefined) break;
      functions.add(i.result!);
    } else if (i.kind === "refcell.new") cells.add(i.result!);
    else if (i.kind === "refcell.set") {
      if (!cells.has(i.cell)) break;
    } else if (i.kind === "call") {
      if (
        !initializesFunction(i) ||
        i.result !== null ||
        i.sharedMethodArity !== undefined ||
        i.prototypeMethod !== undefined ||
        !functions.has(i.args[0]!) ||
        !i.args.slice(1).every((arg) => literals.has(arg))
      )
        break;
    } else {
      if (i.kind === "const" || (i.kind === "string.const" && !i.message)) literals.add(i.result!);
      else if (i.kind === "coerce.to_externref") {
        if (functions.has(i.value)) functions.add(i.result!);
        else if (literals.has(i.value)) literals.add(i.result!);
        else break;
      } else if (i.kind !== "intrinsic" || i.id !== "js.value.undefined" || i.provider) break;
      continue;
    }
    end = at + 1;
  }
  return functions.size ? end : start;
}

/** (#10967) Both successors exit, so the new site is dominated by the old one and
 * runs at most once. No reference can reach the condition or the other return. */
export function deferEnvironments(fn: IrFunction): IrFunction {
  if (fn.blocks.length !== 3 || suspendsFunction(fn) || fn.asyncRuntime) return fn;
  const [entry, ...arms] = fn.blocks;
  const { instrs, terminator: branch } = entry!;
  if (
    branch.kind !== "br_if" ||
    branch.ifFalse.target === branch.ifTrue.target ||
    branch.ifTrue.args.length ||
    branch.ifFalse.args.length ||
    arms.some(
      (b) =>
        b.terminator.kind !== "return" ||
        b.blockArgs.length ||
        (b.id !== branch.ifFalse.target && b.id !== branch.ifTrue.target),
    )
  )
    return fn;

  const start = instrs.findIndex(
    (i) =>
      i.kind !== "closure.cap" &&
      i.kind !== "const" &&
      !(i.kind === "intrinsic" && i.id === "js.value.undefined" && !i.provider),
  );
  const first = instrs[start];
  if (first?.kind !== "closure.new" && first?.kind !== "refcell.new") return fn;
  const end = declarationEnd(instrs, start);
  if (start === end) return fn;
  const group = instrs.slice(start, end);
  const local = new Set(group.map((i) => i.result));
  const readsLocal = (id: IrValueId) => local.has(id);
  const rest = { ...entry!, instrs: [...instrs.slice(0, start), ...instrs.slice(end)] };
  if (blockUses(rest, readsLocal)) return fn;
  const users = arms.filter((b) => blockUses(b, readsLocal));
  if (users.length !== 1) return fn;
  const arm = users[0]!;
  return { ...fn, blocks: [rest, ...arms.map((b) => (b === arm ? { ...arm, instrs: [...group, ...arm.instrs] } : b))] };
}
