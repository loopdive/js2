// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { rawPredecessorCounts } from "./dominance.js";
import {
  asValueId,
  type IrBlock,
  type IrBlockId,
  type IrBranch,
  type IrFunction,
  type IrInstr,
  type IrTerminatorBrIf,
  type IrValueId,
} from "../core/nodes.js";
import { statementIf } from "../core/statements.js";

interface Region {
  readonly instrs: readonly IrInstr[];
  readonly values: readonly IrValueId[];
}

type Rename = (op: IrInstr, aliases: ReadonlyMap<IrValueId, IrValueId>) => IrInstr;

/** Structure only small, single-entry regions. Each visited block belongs
 * to exactly one emitted region, so neither effects nor allocation sites
 * can be duplicated. A simple diamond keeps its continuation outside the if. */
export function planInlineCfg(callee: IrFunction, limit: number, rename: Rename) {
  const { blocks } = callee;
  const entry = blocks[0];
  const resultType = callee.resultTypes[0];
  if (
    !entry ||
    entry.blockArgs.length ||
    callee.resultTypes.length !== 1 ||
    !resultType ||
    blocks.length > limit + 1 ||
    blocks.some((block, i) => block.id !== i)
  )
    return;

  const predecessors = rawPredecessorCounts(callee);
  const visited = new Set<IrBlockId>();
  let next = callee.valueCount;
  const mapped = (value: IrValueId, aliases: ReadonlyMap<IrValueId, IrValueId>) => aliases.get(value) ?? value;

  // Diamond arms may be empty or linear. More complex shared regions stay
  // symbolic; independent conditional arms can still nest in a return tree.
  function linearJoin(start: IrBlockId) {
    const seen = new Set<IrBlockId>();
    for (let id = start; !seen.has(id); ) {
      seen.add(id);
      const block = blocks[id];
      if (!block) return;
      if (predecessors[id]! > 1) return id;
      if (block.terminator.kind !== "br") return;
      id = block.terminator.branch.target;
    }
  }

  /** (#10696) An arm that throws meets nothing again, so what the other one goes on with stays behind the `if`. */
  function failingArm({ ifTrue, ifFalse }: IrTerminatorBrIf) {
    for (const edge of [ifTrue, ifFalse]) {
      const block = blocks[edge.target];
      if (block?.terminator.kind === "unreachable" && block.instrs.at(-1)?.kind === "throw" && !edge.args.length)
        return { edge, block };
    }
    return undefined;
  }

  function follow(edge: IrBranch, aliases: ReadonlyMap<IrValueId, IrValueId>, stop?: IrBlockId): Region | undefined {
    const target = blocks[edge.target];
    if (!target || target.blockArgs.length !== edge.args.length) return;
    const values = edge.args.map((arg) => mapped(arg, aliases));
    if (target.id === stop) return { instrs: [], values };
    const nextAliases = new Map(aliases);
    target.blockArgs.forEach((arg, i) => nextAliases.set(arg, values[i]!));
    return visit(target, nextAliases, stop);
  }

  function visit(block: IrBlock, aliases: ReadonlyMap<IrValueId, IrValueId>, stop?: IrBlockId): Region | undefined {
    if (visited.has(block.id)) return;
    visited.add(block.id);
    const instrs = block.instrs.map((instr) => rename(instr, aliases));
    const term = block.terminator;
    if (term.kind === "return") {
      if (stop !== undefined || term.values.length !== 1) return;
      return { instrs, values: [mapped(term.values[0]!, aliases)] };
    }
    if (term.kind === "br") {
      const suffix = follow(term.branch, aliases, stop);
      if (suffix) return { instrs: [...instrs, ...suffix.instrs], values: suffix.values };
      return;
    }
    if (term.kind !== "br_if") return;
    const failing = failingArm(term);
    if (failing) {
      if (visited.has(failing.block.id)) return;
      visited.add(failing.block.id);
      const arm = failing.block.instrs.map((instr) => rename(instr, aliases));
      const [then, otherwise] = failing.edge === term.ifTrue ? [arm, []] : [[], arm];
      instrs.push({ ...statementIf(mapped(term.condition, aliases), then, otherwise), site: term.site });
      const suffix = follow(failing.edge === term.ifTrue ? term.ifFalse : term.ifTrue, aliases, stop);
      return suffix && { instrs: [...instrs, ...suffix.instrs], values: suffix.values };
    }
    const first = linearJoin(term.ifTrue.target);
    const join =
      first === undefined || first === stop || first !== linearJoin(term.ifFalse.target) ? undefined : blocks[first];
    if (join && (predecessors[join.id] !== 2 || join.blockArgs.length > 1)) return;
    const boundary = join?.id ?? stop;
    const then = follow(term.ifTrue, aliases, boundary);
    const otherwise = follow(term.ifFalse, aliases, boundary);
    if (!then || !otherwise || then.values.length !== otherwise.values.length || then.values.length > 1) return;
    const cond = mapped(term.condition, aliases);
    const type = boundary === undefined ? resultType : blocks[boundary]?.blockArgTypes[0];
    const value = then.values.length === 1 && type ? asValueId(next++) : undefined;
    if (value !== undefined && type) {
      instrs.push({
        kind: "if",
        cond,
        then: then.instrs,
        thenValue: then.values[0]!,
        else: otherwise.instrs,
        elseValue: otherwise.values[0]!,
        result: value,
        resultType: type,
        site: term.site,
      });
    } else {
      if (then.values.length) return;
      instrs.push({
        kind: "if.stmt",
        cond,
        then: then.instrs,
        else: otherwise.instrs,
        result: null,
        resultType: null,
        site: term.site,
      });
    }
    if (!join) return { instrs, values: value === undefined ? [] : [value] };
    const nextAliases = new Map(aliases);
    if (value !== undefined) nextAliases.set(join.blockArgs[0]!, value);
    const suffix = visit(join, nextAliases, stop);
    if (suffix) return { instrs: [...instrs, ...suffix.instrs], values: suffix.values };
  }

  const body = visit(entry, new Map());
  if (!body || body.values.length !== 1 || visited.size !== blocks.length) return;
  return { instrs: body.instrs, returnValue: body.values[0]!, valueCount: next };
}
