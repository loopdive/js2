// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8943) Start-up code calls helpers that give one kind of object after the other its prototype or its methods. Such a
// call runs at most once, so its values are kept apart from those of the other calls: the function, with everything in
// it, is analysed as a copy of its own.
import { ts } from "../../../ts-api.js";
import type { FunctionNode } from "./source-index.js";

/** `fn` as one call runs it. The functions and names inside belong to the copy. */
export interface Copy {
  readonly fn: FunctionNode;
  /** The copy whose code defines `fn`, none for the file as it is written. */
  readonly around?: Copy;
  readonly site: ts.Node;
  readonly caller?: Copy;
}

/** Whether `copy` has a `node` of its own. */
const covers = ({ fn }: Copy, node: ts.Node): boolean => node !== fn && fn.pos <= node.pos && node.end <= fn.end;

/** The copy that `node`, seen from the code of `copy`, belongs to. */
export function copyOf(node: ts.Node, copy: Copy | undefined): Copy | undefined {
  let found = copy;
  while (found && !covers(found, node)) found = found.around;
  return found;
}

/** The function whose code evaluates `node` once per call, null where it may do so more often, or undefined at the top. */
export function runsWith(node: ts.Node): ts.Node | null | undefined {
  for (let inner = node, { parent } = node; parent; inner = parent, { parent } = parent) {
    if (ts.isFunctionLike(parent)) return parent;
    if (ts.isIterationStatement(parent, false) && !isEvaluatedOnce(parent, inner)) return null;
    if (ts.isPropertyDeclaration(parent) && parent.initializer === inner) return null;
  }
  return undefined;
}

const isEvaluatedOnce = (loop: ts.IterationStatement, part: ts.Node): boolean =>
  (ts.isForStatement(loop) && loop.initializer === part) ||
  ((ts.isForInStatement(loop) || ts.isForOfStatement(loop)) && loop.expression === part);

export class Copies {
  readonly #bySite = new Map<ts.Node, Copy[]>();
  readonly #copied = new Set<ts.Node>();
  /** Copying again is worth as much code as the file has, and no more. */
  #left: number;

  constructor(source: ts.SourceFile) {
    this.#left = source.end;
  }

  /** The copy that the call at `site` in the code of `caller` runs, or undefined where the call shares one. */
  at(site: ts.Node, caller: Copy | undefined, fn: FunctionNode, around: Copy | undefined): Copy | undefined {
    if (!this.#bySite.has(site)) this.#bySite.set(site, []);
    const made = this.#bySite.get(site)!;
    const known = made.find((copy) => copy.fn === fn && copy.caller === caller && copy.around === around);
    if (known) return known;
    if (runsWith(site) !== caller?.fn || isRunning(fn, caller)) return undefined;
    if (this.#copied.has(fn)) {
      const size = fn.end - fn.pos;
      if (size > this.#left) return undefined;
      this.#left -= size;
    }
    this.#copied.add(fn);
    const copy = { fn, around, site, caller };
    made.push(copy);
    return copy;
  }
}

function isRunning(fn: FunctionNode, copy: Copy | undefined): boolean {
  for (let running = copy; running; running = running.caller) if (running.fn === fn) return true;
  return false;
}

/** What is kept for a node, or a built-in by its name, once for each copy of the code around it. */
export class PerCopy<V> {
  readonly #kept = new Map<ts.Node | string, { readonly copy?: Copy; readonly role: string; readonly value: V }[]>();

  find(at: ts.Node | string, role: string, copy: Copy | undefined): V | undefined {
    return this.#kept.get(at)?.find((each) => each.role === role && each.copy === copy)?.value;
  }

  get(at: ts.Node | string, role: string, copy: Copy | undefined, make: () => V): V {
    const known = this.find(at, role, copy);
    if (known !== undefined) return known;
    const value = make();
    if (!this.#kept.has(at)) this.#kept.set(at, []);
    this.#kept.get(at)!.push({ copy, role, value });
    return value;
  }

  /** In every copy. */
  all(at: ts.Node | string, role: string): V[] {
    return (this.#kept.get(at) ?? []).filter((each) => each.role === role).map(({ value }) => value);
  }

  *values(): Iterable<V> {
    for (const kept of this.#kept.values()) for (const { value } of kept) yield value;
  }
}
