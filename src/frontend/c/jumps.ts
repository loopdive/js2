// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Function-scope C labels can enter loops, switches and either arm of an if.
 * Split at these entries and dispatch with the ordinary C loop and switch.
 * Keep branches without extra entries together, even inside a large switch. */
import { refuse } from "./diagnostics.js";
import type { Expression, FunctionDefinition, Node, Statement } from "./syntax.js";
import { nodesOf } from "./syntax-walk.js";
import { INT } from "./types.js";

interface Targets {
  readonly stop?: number | "switch";
  readonly next?: number;
}
type Block = Statement[];

export function resolveJumps(fn: FunctionDefinition): FunctionDefinition | undefined {
  const nodes = nodesOf(fn.body!);
  const blocks: Block[] = [[]]; // zero leaves the dispatcher
  const allocate = () => blocks.push([]) - 1;
  const labels = new Map<string, number>();
  for (const node of nodes)
    if (node.kind === "label") {
      if (labels.has(node.name)) refuse(`duplicate label ${node.name}`, node);
      labels.set(node.name, allocate());
    }
  for (const node of nodes)
    if (node.kind === "goto" && !labels.has(node.name)) refuse(`goto to missing label ${node.name}`, node);
  if (!labels.size) return undefined;
  const { position } = fn;
  const pc = { kind: "name", local: "<pc>", name: "<pc>", position } as const;
  const number = (n: number): Expression => ({ kind: "number", type: INT, value: BigInt(n), position });
  const jump = (n: number): Statement => ({
    kind: "block",
    position,
    statements: [
      {
        kind: "expression",
        position,
        value: { kind: "assign", operator: undefined, target: pc, value: number(n), position },
      },
      { kind: "continue", position },
    ],
  });
  const block = (statements: Block, at: Node): Statement => ({ kind: "block", statements, position: at.position });
  function sequence(out: Block, list: readonly Statement[], targets: Targets): Block {
    for (const statement of list) out = append(out, statement, targets);
    return out;
  }
  function append(out: Block, s: Statement, t: Targets): Block {
    switch (s.kind) {
      case "block":
        return sequence(out, s.statements, t);
      case "label": {
        const id = labels.get(s.name)!;
        out.push(jump(id));
        return append(blocks[id]!, s.body, t);
      }
      case "goto":
        out.push(jump(labels.get(s.name)!));
        break;
      case "break":
        if (t.stop === undefined) refuse("break stands outside of a loop or switch", s);
        out.push(t.stop === "switch" ? s : jump(t.stop));
        break;
      case "continue":
        if (!t.next) refuse("continue stands outside of a loop", s);
        out.push(jump(t.next));
        break;
      case "if": {
        const yes: Block = [],
          no: Block = [];
        const left = append(yes, s.then, t),
          right = s.else ? append(no, s.else, t) : no;
        out.push({ ...s, then: block(yes, s), else: s.else ? block(no, s) : undefined });
        if (left === yes && right === no) break;
        const end = allocate();
        left.push(jump(end));
        (s.else ? right : out).push(jump(end));
        return blocks[end]!;
      }
      case "switch": {
        // A switch with no internal entry points or loops can stay structured.
        if (
          !nodesOf([s]).some((n) => n.kind === "label" || n.kind === "for" || n.kind === "while" || n.kind === "do")
        ) {
          out.push({
            ...s,
            clauses: s.clauses.map((c) => ({ ...c, body: sequence([], c.body, { ...t, stop: "switch" }) })),
          });
          break;
        }
        const stop = allocate(),
          starts = s.clauses.map(allocate);
        const clauses = s.clauses.map((clause, i) => {
          sequence(blocks[starts[i]!]!, clause.body, { ...t, stop }).push(jump(starts[i + 1] ?? stop));
          return { test: clause.test, body: [jump(starts[i]!)] };
        });
        out.push({ ...s, clauses }, jump(stop));
        return blocks[stop]!;
      }
      case "while":
      case "do":
      case "for": {
        const test = allocate(),
          run = allocate(),
          stop = allocate();
        const step = s.kind === "for" && s.step;
        const next = step ? allocate() : test;
        if (s.kind === "for" && s.first) out.push(s.first);
        out.push(jump(s.kind === "do" ? run : test));
        blocks[test]!.push(
          s.condition
            ? { kind: "if", position: s.position, condition: s.condition, then: jump(run), else: jump(stop) }
            : jump(run),
        );
        append(blocks[run]!, s.body, { next, stop }).push(jump(next));
        if (step) blocks[next]!.push({ kind: "expression", position: s.position, value: step }, jump(test));
        return blocks[stop]!;
      }
      default:
        out.push(s);
    }
    return out;
  }
  const start = allocate();
  sequence(blocks[start]!, fn.body!, {}).push(jump(0));
  const clauses = blocks.slice(1).map((body, i) => ({ test: i + 1, body }));
  return {
    ...fn,
    body: [
      {
        kind: "declaration",
        position,
        variables: [{ ...pc, type: INT, initializer: number(start), storage: "automatic" }],
      },
      { kind: "while", position, condition: pc, body: { kind: "switch", position, value: pc, clauses } },
    ],
  };
}
