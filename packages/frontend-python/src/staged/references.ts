// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Trace Python ownership independently of snapshots and the evaluator's undo log. */
import type { Node, Statement } from "../syntax.js";
import { machineOf } from "./suspension.js";
import { closureTuple } from "./closures.js";
import type { Evaluator } from "./evaluator.js";
import type { Cells, Stored, Value } from "./values.js";

export function rootsOf(run: Evaluator): References {
  const refs = new References();
  for (const frame of run.frames) refs.cells(frame.cells);
  refs.cells(run.modules);
  refs.cells(run.settings);
  for (const err of run.handled) {
    refs.keep(err.value);
    for (const arg of err.args ?? []) refs.keep(arg);
  }
  return refs;
}

/** A standalone yield leaves no pending expression. Active loop iterators
 * and context manager exits are tracked explicitly on the machine. */
function trackedStack(body: readonly Statement[], point: Node): boolean {
  return body.some((stmt) => {
    if (stmt === point) return true;
    if (stmt.kind === "if") return trackedStack(stmt.then, point) || trackedStack(stmt.otherwise, point);
    return (
      (stmt.kind === "try" || stmt.kind === "with" || stmt.kind === "for" || stmt.kind === "while") &&
      trackedStack(stmt.body, point)
    );
  });
}

/** Trace the roots iteratively so cycles and deeply nested tuples are safe. */
export class References {
  private readonly seen = new Set<Stored>();
  private readonly visited = new Set<Cells>();
  private readonly pending: Stored[] = [];

  uncertain = false;
  constructor(private readonly outside?: References) {}
  has(value: Stored): boolean {
    return this.seen.has(value);
  }
  count(target: Value): number {
    let count = 0;
    this.reaches(
      () => false,
      (v) => {
        if (v === target) count++;
      },
    );
    return count;
  }
  disconnectedCycle(target: Value): boolean {
    const edges = new References(this);
    edges.follow(target);
    return edges.reaches((v) => v === target);
  }

  cells(source?: Cells): void {
    if (!source || this.visited.has(source)) return;
    this.visited.add(source);
    for (const value of source.values()) this.pending.push(value);
  }
  keep(...values: (Value | undefined)[]): void {
    for (const v of values) if (v) this.pending.push(v);
  }

  reaches(test: (value: Stored) => boolean, edge?: (value: Stored) => void): boolean {
    while (this.pending.length) {
      const value = this.pending.pop()!;
      if (this.outside?.has(value)) continue;
      edge?.(value);
      if (this.seen.has(value)) continue;
      this.seen.add(value);
      if (test(value)) return true;
      this.follow(value);
    }
    return false;
  }

  /** Reference counting cannot collect a disconnected cycle until cyclic GC runs. */
  cycleThrough(target: Value): boolean {
    const edges = new References();
    edges.follow(target);
    return edges.reaches((value) => value === target) || edges.uncertain;
  }

  private follow(value: Stored): void {
    switch (value.kind) {
      case "list":
      case "module":
        this.cells(value.cells);
        break;
      case "instance":
        this.cells(value.cells);
        this.cells(value.slotValues);
        this.cells(value.descriptorSlots);
        this.keep(value.type, value.tupleValue, value.container, value.iteratorValue);
        break;
      case "class":
        this.cells(value.cells);
        this.keep(value.metaclass, ...value.bases);
        break;
      case "dict":
      case "set":
      case "frozenset":
        this.cells(value.cells);
        this.cells(value.attributes);
        this.cells(value.factory);
        for (const [name, key] of value.keys) if (value.cells.peek(name)) this.keep(key);
        break;
      case "tuple":
        for (const v of value.items) this.pending.push(v);
        break;
      case "slice":
        this.keep(value.start, value.stop, value.step);
        break;
      case "view":
        this.keep(value.of);
        break;
      case "method":
        this.keep(value.self, value.callee);
        break;
      case "super":
        this.keep(value.self, value.owner);
        break;
      case "builtin":
        this.keep(value.self);
        break;
      case "descriptor":
        this.keep(value.callee, value.setter, value.deleter, value.metadata?.get("__doc__"));
        break;
      case "cell":
        {
          const captured = value.bindings.peek(value.key);
          if (captured) this.pending.push(captured);
        }
        break;
      case "function":
        this.cells(value.cells);
        this.cells(value.properties);
        // Method ownership is evaluator metadata. Python retains __class__ only through an actual closure cell.
        for (const v of value.defaultsFor().values()) this.pending.push(v);
        this.cells(value.scope.module.cells);
        if (value.scope.outer) this.keep(closureTuple(value));
        break;
      case "iterator":
        if (value.retained) this.keep(value.retained());
        else {
          const machine = machineOf(value);
          if (machine?.finished) break;
          const point = machine?.running ? machine.scope?.statement : machine?.standaloneYield;
          if (
            !machine?.scope ||
            ((machine.running || machine.started) && !(point && machine.fn && trackedStack(machine.fn.body, point)))
          )
            this.uncertain = true;
          else {
            this.keep(machine.fn, ...machine.retained);
            this.cells(machine.scope.cells);
          }
        }
        break;
      case "unclear":
        // Suspended generators and values blurred by branch joins
        // can hide references in state the evaluator cannot inspect.
        this.uncertain = true;
        break;
    }
  }
}
