// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) A decimal bound of a relational test against a runtime load.
// Keep the producer's lowering only when the exact token became one
// unmodified f64 operand and the comparison still controls the branch.

import { ts } from "../../ts-api.js";
import {
  forEachNestedBuffer,
  mapArray,
  mapNestedBuffers,
  type IrBinop,
  type IrFunction,
  type IrInstr,
  type IrValueId,
} from "../core/nodes.js";
import { trackBound, trackFunctionText } from "../lowering/output-literal.js";

const comparisons = new Map<ts.SyntaxKind, IrBinop>([
  [ts.SyntaxKind.GreaterThanToken, "f64.gt"],
  [ts.SyntaxKind.GreaterThanEqualsToken, "f64.ge"],
  [ts.SyntaxKind.LessThanToken, "f64.lt"],
  [ts.SyntaxKind.LessThanEqualsToken, "f64.le"],
]);

type Text = ReturnType<typeof trackFunctionText>;
interface Span {
  operator: number;
  start: number;
  end: number;
}
interface Candidate extends Span {
  op: IrBinop;
  owners: Text[];
  origin: ReturnType<typeof trackBound>;
}

function decimal(text: string) {
  return /^[1-9][0-9]{0,9}$/.test(text) && Number(text) <= 2147483647;
}

export function trackComparisons(source: ts.SourceFile) {
  const sites: Candidate[] = [];
  // A direct if statement must contain the keyword, even with comments
  // between its tokens. Avoid a walk in programs with no such branch.
  if (!source.text.includes("if")) return sites;
  const waiting: ts.Node[] = [source];
  const add = (node: ts.Node) => {
    waiting.push(node);
  };
  const owners = new Map<ts.Node, Text>();
  while (waiting.length) {
    const node = waiting.pop()!;
    ts.forEachChild(node, add);
    if (!ts.isIfStatement(node) || !ts.isBinaryExpression(node.expression)) continue;
    const { left, right, operatorToken } = node.expression;
    const op = comparisons.get(operatorToken.kind);
    if (!op || !ts.isNumericLiteral(right) || !(ts.isIdentifier(left) || ts.isPropertyAccessExpression(left))) continue;
    const start = right.getStart(source);
    if (!decimal(source.text.slice(start, right.end))) continue;
    const texts: Text[] = [];
    let parent: ts.Node | undefined = node.parent;
    for (; parent && parent !== source; parent = parent.parent) {
      // A class can preserve the entire declaration, including static blocks.
      if (ts.isClassLike(parent)) break;
      if (!ts.isFunctionLike(parent)) continue;
      let text = owners.get(parent);
      if (!text) {
        text = trackFunctionText(parent);
        owners.set(parent, text);
      }
      texts.push(text);
    }
    if (parent === source)
      sites.push({
        operator: operatorToken.getStart(source),
        start,
        end: right.end,
        op,
        owners: texts,
        origin: trackBound(right),
      });
  }
  return sites;
}

export interface ComparisonSite extends Span {
  index: number;
  result: IrValueId;
}

export function comparisonSites(candidates: Candidate[], functions: readonly IrFunction[]) {
  // Every enclosing function has to have been emitted with its source
  // omitted. An unknown owner or a second use of the token rules it out.
  const byValue = new Map(
    candidates
      .filter(({ owners, origin }) => origin.value && !origin.duplicate && owners.every((o) => o.retained === false))
      .map((c) => [c.origin.value, c]),
  );
  if (!byValue.size) return [];
  const sites = new Map<Candidate, ComparisonSite | undefined>();
  for (const [index, fn] of functions.entries()) {
    const visit = (body: readonly IrInstr[]) => {
      for (const [i, instr] of body.entries()) {
        forEachNestedBuffer(instr, visit);
        if (instr.kind !== "const" || instr.value.kind !== "f64") continue;
        const candidate = byValue.get(instr.value);
        if (!candidate) continue;
        const { operator, start, end, op } = candidate;
        const load = body[i - 1],
          compare = body[i + 1],
          branch = body[i + 2];
        const unique = !sites.has(candidate);
        sites.set(candidate, undefined);
        if (
          unique &&
          instr.result !== null &&
          (load?.kind === "class.get" || load?.kind === "slot.read" || load?.kind === "global.get") &&
          compare?.kind === "binary" &&
          compare.op === op &&
          compare.lhs === load.result &&
          compare.rhs === instr.result &&
          branch?.kind === "if.stmt" &&
          branch.cond === compare.result
        )
          sites.set(candidate, { operator, start, end, index, result: instr.result });
      }
    };
    for (const block of fn.blocks) visit(block.instrs);
  }
  return [...sites.values()]
    .filter((site): site is ComparisonSite => site !== undefined)
    .sort((a, b) => a.operator - b.operator);
}

interface Edit {
  readonly op: IrBinop;
  readonly original: number;
  readonly value: { kind: "f64"; value: number };
}

// An instruction can occur inside a nested loop or conditional. Visit each
// affected function once and require the producer's adjacent constant and test.
function editedFunction(fn: IrFunction, edits: ReadonlyMap<IrValueId, Edit>) {
  let changed = 0;
  function replace(body: readonly IrInstr[]): readonly IrInstr[] {
    let comparison: IrBinop | undefined;
    return mapArray(body, (instr, i) => {
      if (comparison && instr.kind === "binary") {
        const op = comparison;
        comparison = undefined;
        return instr.op === op ? instr : { ...instr, op };
      }
      if (instr.kind !== "const" || instr.result === null) return mapNestedBuffers(instr, replace);
      const edit = edits.get(instr.result);
      if (!edit || instr.value.kind !== "f64" || instr.value.value !== edit.original) return instr;
      const next = body[i + 1];
      if (next?.kind !== "binary" || next.rhs !== instr.result) return instr;
      comparison = edit.op;
      changed++;
      return { ...instr, value: edit.value };
    });
  }
  const blocks = mapArray(fn.blocks, (block) => {
    const instrs = replace(block.instrs);
    return instrs === block.instrs ? block : { ...block, instrs };
  });
  return changed === edits.size ? { ...fn, blocks } : undefined;
}

// The lowering may already have cached answers for the original function.
// Give the optimizer the same fresh operand and owner as on a later edit.
export function initialComparison(functions: IrFunction[], site: ComparisonSite, candidates: Candidate[]) {
  const test = candidates.find(({ operator }) => operator === site.operator);
  const original = test?.origin.value;
  if (!test || original?.kind !== "f64") return;
  const value = { ...original };
  const edit = { original: original.value, op: test.op, value };
  const fn = editedFunction(functions[site.index]!, new Map([[site.result, edit]]));
  if (!fn) return;
  functions[site.index] = fn;
  return value;
}

// A saved revision can be older than the preceding command. Compare every
// gap, even when several tests have changed since that revision. Only the
// direction character and the digits of a proven decimal bound may vary.
export function changeBounds(
  functions: IrFunction[],
  sites: readonly ComparisonSite[],
  before: string,
  after: string,
  current: readonly Candidate[],
) {
  if (!sites.length || before === after) return;
  const byPosition = new Map(current.map((candidate) => [candidate.operator, candidate]));
  const edits = new Map<number, Map<IrValueId, Edit>>();
  let offset = 0;
  let observed: Edit["value"] | undefined;
  for (const { operator, start, end, index, result } of sites) {
    const next = byPosition.get(operator);
    if (
      !next ||
      next.start !== start ||
      next.end !== end ||
      !after.startsWith(before.slice(offset, operator), offset) ||
      !after.startsWith(before.slice(operator + 1, start), operator + 1)
    )
      return;
    offset = end;
    const token = after.slice(start, end);
    if (before[operator] === after[operator] && token === before.slice(start, end)) continue;
    const value = { kind: "f64", value: Number(token) } as const;
    const body = edits.get(index) ?? new Map<IrValueId, Edit>();
    body.set(result, { op: next.op, original: Number(before.slice(start, end)), value });
    edits.set(index, body);
    observed ??= value;
  }
  if (!observed || !after.startsWith(before.slice(offset), offset)) return;
  for (const [index, body] of edits) {
    const fn = editedFunction(functions[index]!, body);
    if (!fn) return;
    functions[index] = fn;
  }
  // The optimizer tracks one literal. It compares all other edits exactly
  // as part of its input, including every changed binary operation.
  return observed;
}
