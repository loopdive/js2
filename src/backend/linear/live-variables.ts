// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8531) Which variables of a function are read again after the head of a loop: in the pass that begins there, in a later
// one or behind the loop. What only a variable that is not among them refers to can be given back. A variable that the
// loop does not assign (#9466) refers to nothing its passes allocate, so it does not matter to them.

import { assignedIn } from "./local-facts.js";
import type { Loop, NeutralInstr } from "../../wasm/model/neutral-instructions.js";

type Live = ReadonlySet<number>;
/** What is live where a branch to each label goes, the innermost last. */
type Labels = readonly Live[];

const NONE: Live = new Set();

/** For each loop of a body, those of `variables` that it assigns and that are live at its head. */
export function liveAtLoops(body: readonly NeutralInstr[], variables: Live): ReadonlyMap<Loop<NeutralInstr>, Live> {
  const heads = new Map<Loop<NeutralInstr>, Live>();
  new Liveness(variables, heads).before(body, NONE, [NONE], NONE);
  for (const [loop, live] of heads) {
    const assigned = assignedIn(loop.body);
    heads.set(loop, new Set([...live].filter((variable) => assigned.has(variable))));
  }
  return heads;
}

class Liveness {
  readonly #variables: Live;
  readonly #heads: Map<Loop<NeutralInstr>, Live>;

  constructor(variables: Live, heads: Map<Loop<NeutralInstr>, Live>) {
    this.#variables = variables;
    this.#heads = heads;
  }

  /** What is live before `body` when `after` is live behind it. An exception may leave it anywhere for `caught`. */
  before(body: readonly NeutralInstr[], after: Live, labels: Labels, caught: Live): Live {
    let live = union(after, caught);
    for (let index = body.length - 1; index >= 0; index--) {
      const instr = body[index]!;
      if (instr.op === "local.get")
        live = this.#variables.has(instr.index) ? union(live, new Set([instr.index])) : live;
      else if (instr.op === "local.set" || instr.op === "local.tee") live = without(live, instr.index, caught);
      else live = this.#control(instr, live, labels, caught);
    }
    return live;
  }

  #control(instr: NeutralInstr, after: Live, labels: Labels, caught: Live): Live {
    const label = (depth: number): Live => labels[labels.length - 1 - depth]!;
    const inside = [...labels, after];
    switch (instr.op) {
      case "br":
        return union(label(instr.depth), caught);
      case "br_if":
        return union(after, label(instr.depth));
      case "br_table":
        return [...instr.targets, instr.defaultDepth].map(label).reduce(union, caught);
      case "return":
      case "return_call":
      case "function.tail_call":
      case "throw":
      case "unreachable":
        return caught;
      case "block":
        return this.before(instr.body, after, inside, caught);
      case "if":
        return union(
          this.before(instr.then, after, inside, caught),
          this.before(instr.else ?? [], after, inside, caught),
        );
      case "try_table": {
        const handlers = instr.catches.map(({ depth }) => label(depth)).reduce(union, caught);
        return this.before(instr.body, after, inside, handlers);
      }
      case "loop":
        return this.#loop(instr, after, labels, caught);
      case "sequence.scan":
        return this.before(instr.body, after, labels, caught);
      default:
        return after;
    }
  }

  /** A pass may read what the one before it left. */
  #loop(loop: Loop<NeutralInstr>, after: Live, labels: Labels, caught: Live): Live {
    let head = this.#heads.get(loop) ?? NONE;
    for (;;) {
      const next = union(head, this.before(loop.body, after, [...labels, head], caught));
      this.#heads.set(loop, next);
      if (next.size === head.size) return next;
      head = next;
    }
  }
}

/** One of the two when it holds the other. */
function union(left: Live, right: Live): Live {
  const [small, large] = left.size < right.size ? [left, right] : [right, left];
  const missing = [...small].filter((variable) => !large.has(variable));
  return missing.length ? new Set([...large, ...missing]) : large;
}
function without(live: Live, variable: number, caught: Live): Live {
  if (!live.has(variable) || caught.has(variable)) return live;
  return new Set([...live].filter((other) => other !== variable));
}
