// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7354 U) Abort bodies. Under the `unlowerableBodies` policy of the Prepared producer, a function whose body the
// path cannot lower gets a body that is the run-time abort, instead of the compile-time refusal of the whole program:
// a program that never calls the function compiles and runs, one that calls it ends there.
// (#9943) A function that nothing runs gets the same body, without a row here (`hasAbortBody`).
//
// The abort is the `unreachable` terminator, a Wasm trap: no `catch` or `finally` of the program runs, so a program
// that expects a throw cannot be satisfied by it. Entering the function ends the program, which is why the effects its
// body would have had (writes to outer variables, calls) need no stand-in. Everything else about the function is its
// declaration's, not its body's: its parameters and result, its captures, its function object (`length`, `name`,
// identity, the constructor bit, its strictness), so a program that creates, stores, passes, compares or `typeof`s it
// sees JavaScript's answer.
//
// (#9021) `AbortBodies` is also the retry record of the policy `"throw"` (`unsupported-throws.ts`), whose smaller owners
// throw an Error. A refusal keeps the node it was raised at, and each policy finds its owner from there (`ownerOf`).
//
// Who owns a refusal here (one rule, `ordinaryOwner`): the innermost function expression or script-level function
// declaration around the refused construct. A refusal inside an arrow, a method, an accessor or a nested declaration
// belongs to the function around it: those are lowered with their enclosing function, and aborting the enclosing
// function never runs them either. A refusal with no such owner (top-level code) stays the program's. (#7874) A
// generator declaration owns its refusal like any other: it gets no frame, so the program ends at its call, one step
// before the resume that would have run the refused body. Async functions refuse before any body is lowered (a
// declaration in signature planning, an expression in its enclosing function), so none is an owner today.

import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrFunction } from "../nodes.js";
import { emitThrowNativeError } from "../realm/throw-reference-error.js";
import type { AbortAnswer } from "../program/dynamic-value-chains.js";
import { IrUnsupportedError } from "../outcomes.js";
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import type { IrUnitId } from "../identity.js";

const noInspection = () => false;

type OrdinaryFunction = ts.FunctionExpression | ts.FunctionDeclaration;

/** One function that got the abort body: its Wasm name (a trap's frame names it) and the refusal it replaces. */
export interface AbortBodyRow {
  readonly unit: IrUnitId;
  readonly name: string;
  readonly line: number;
  readonly column: number;
  readonly code: string;
  readonly detail: string;
}

/**
 * (#7486) One run-time abort site (`js.value.unsupported_at`), at the index of its program-wide id, which the trap
 * leaves in the exported global `__js_value_unsupported_site`: the function it was legalized in, and why it aborts.
 */
export interface AbortSiteRow {
  readonly name: string;
  readonly detail: string;
  /** The source function's place, where the policy reports places (`unsupported-throws.ts`). */
  readonly place?: Partial<SourcePlace>;
}

/** A place in the source; a whole file has no line. */
export interface SourcePlace {
  readonly file: string;
  readonly line?: number;
  readonly column?: number;
  /** The function around it, where it has a name. */
  readonly function?: string;
}

/** The function that owns a refusal raised at `node` (see the header), if any. */
function ordinaryOwner(node: ts.Node): OrdinaryFunction | undefined {
  // A transform may hand the lowering a clone; ownership is the original node's, so a retry meets the same owner.
  for (let current: ts.Node | undefined = ts.getOriginalNode(node); current; current = current.parent)
    if (ts.isFunctionExpression(current) || (ts.isFunctionDeclaration(current) && ts.isSourceFile(current.parent)))
      return current;
  return undefined;
}

/** What is kept of an `IrUnsupportedError`: the error's own stack holds all that the functions on it had captured. */
export type Refusal = Pick<IrUnsupportedError, "code" | "message">;

/** Where each refusal was raised: the innermost node that was being lowered or legalized. */
const origins = new WeakMap<IrUnsupportedError, ts.Node>();

/**
 * `error` with its origin `node` (raised while lowering or legalizing it), unless a node inside `node` is it already.
 * Anything but a named refusal passes through untouched: an invariant is never absorbed.
 */
export function ownRefusal(error: unknown, node: ts.Node | undefined): unknown {
  if (error instanceof IrUnsupportedError && node && isWritten(node) && !origins.has(error)) origins.set(error, node);
  return error;
}

/** Not made by the lowering, which makes such a node anew in each retry: none of them may own a refusal. */
const isWritten = (node: ts.Node): boolean => ts.getOriginalNode(node).pos >= 0;

/** `lower()`, whose named refusals originate in `node` (see {@link ownRefusal}). */
export function owningRefusals<T>(node: ts.Node, lower: () => T): T {
  try {
    return lower();
  } catch (error) {
    throw ownRefusal(error, node);
  }
}

/** `builder`'s function (its parameters already added) with the abort, or the throw of `message`, as its whole body. */
export function abortBody(
  builder: IrFunctionBuilder,
  message: string | undefined,
  closureSubtype?: IrFunction["closureSubtype"],
): IrFunction {
  builder.openBlock();
  if (message !== undefined) emitThrowNativeError(builder, "Error", message);
  builder.terminate({ kind: "unreachable" });
  return builder.finish(closureSubtype);
}

/**
 * The policy `unlowerableBodies: "abort"`, and its record, which has two roles: the abort bodies (which functions got
 * the abort body, `rows`) and (#7486) the site diagnostics (why each run-time abort site aborts, `sites`, whose ids
 * only a build with this record emits). The caller that switches it on reads both after the compile.
 */
export class AbortBodies {
  /** (#9021) Whether what was refused throws an Error instead, so the realm holds the Error family. */
  readonly throwsErrors: boolean = false;
  protected readonly refusals = new Map<ts.Node, Refusal>();
  readonly #rows = new Map<ts.Node, AbortBodyRow>();
  readonly #sites: AbortSiteRow[] = [];
  /** (#7732) The ids of the program's shared sites, by reason. */
  readonly #shared = new Map<string, number>();

  /** The sites that end the program under every policy. */
  protected readonly provisional = new Set<AbortSiteRow>();

  /**
   * `meet` hears of each site's reason and answers whether the site is provisional: a compile with one is only kept when
   * the program does not reach it. It may throw to end the compile.
   */
  constructor(private readonly meet: (reason: string) => boolean = noInspection) {}

  /** `node` was refused: it gets the abort body. */
  has(node: ts.Node): boolean {
    return this.refusals.size > 0 && this.refusals.has(ts.getOriginalNode(node));
  }

  /** What entering the refused `node` throws; undefined where it aborts (see `unsupported-throws.ts`). */
  messageOf(_node: ts.Node): string | undefined {
    return undefined;
  }

  /** The node that takes a refusal raised at `origin`, in the unit declared by `unitDeclaration`, if any does. */
  protected ownerOf(origin: ts.Node | undefined, unitDeclaration: ts.Node | undefined): ts.Node | undefined {
    const owner = (origin && ordinaryOwner(origin)) ?? (unitDeclaration && ordinaryOwner(unitDeclaration));
    return owner && !this.refusals.has(owner) ? owner : undefined;
  }

  /** `owner` takes `error`. */
  protected refuse(owner: ts.Node, { code, message }: Refusal): void {
    this.refusals.set(owner, { code, message });
  }

  /**
   * `lower()` (one unit's lowering), repeated once per function that turns out to own a refusal, which then gets the
   * abort body. Deciding first and lowering again means the accepted lowering is one clean pass: no half-lowered
   * state of a refused body survives, only the allocation sites and (#7486) abort sites it minted, which are dropped.
   * A refusal no function owns (`unitDeclaration` is the unit's own, absent for top-level code), or owned by a
   * function that has the abort body already (its signature, not its body, refused), stays the program's.
   */
  lower<T>(allocations: AllocSiteRegistry, unitDeclaration: ts.Node | undefined, lower: () => T): T {
    for (;;) {
      const mark = allocations.size;
      const sites = this.#sites.length;
      try {
        return lower();
      } catch (error) {
        if (!(error instanceof IrUnsupportedError)) throw error;
        const owner = this.ownerOf(origins.get(error), unitDeclaration);
        if (owner === undefined) throw error;
        this.refuse(owner, error);
        allocations.truncate(mark);
        this.#sites.length = sites;
        for (const [reason, id] of this.#shared) if (id >= sites) this.#shared.delete(reason);
      }
    }
  }

  /** Name the rows of a unit's lowered `functions` that got the abort body. */
  report(functions: readonly IrFunction[], sourceOf: (unit: IrUnitId) => ts.Node | undefined): void {
    for (const fn of functions) {
      const node = sourceOf(fn.unitId);
      const refusal = node && this.refusals.get(node);
      if (!node || !refusal) continue;
      const source = node.getSourceFile();
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
      this.#rows.set(node, {
        unit: fn.unitId,
        name: fn.name,
        line: line + 1,
        column: character + 1,
        code: refusal.code,
        detail: refusal.message,
      });
    }
  }

  /**
   * (#7486) The id of a new run-time abort site in `fn` with `reason`, or (#7732) where `shared`, the program's one site
   * with `reason` (named by the function that minted it): an abort every site of an operation kind takes alike.
   */
  site(fn: IrFunction, reason: string, shared = false, source?: ts.Node): AbortAnswer {
    const known = shared ? this.#shared.get(reason) : undefined;
    const id = known ?? this.#sites.push(this.siteRow(fn, reason, shared ? undefined : source)) - 1;
    if (shared) this.#shared.set(reason, id);
    const row = this.#sites[id]!;
    if (!this.meet(reason)) return this.answerAt(id, row);
    this.provisional.add(row);
    return id;
  }

  /** The row of a new site in `fn`, whose body is written in `source`. */
  protected siteRow(fn: IrFunction, reason: string, _source: ts.Node | undefined): AbortSiteRow {
    return { name: fn.name, detail: reason };
  }

  /** What the site `id`, whose row is `_row`, does. */
  protected answerAt(id: number, _row: AbortSiteRow): AbortAnswer {
    return id;
  }

  /** (#9375) Only plain site diagnostics survive a source edit. Refusals
   * belong to the old AST and inspection callbacks must run in order. */
  snapshotSites() {
    if (this.meet !== noInspection || this.refusals.size || this.#rows.size) return;
    return { sites: this.sites(), shared: [...this.#shared] };
  }

  restoreSites(saved: NonNullable<ReturnType<AbortBodies["snapshotSites"]>>) {
    if (this.#sites.length || !this.snapshotSites()) return false;
    for (const row of saved.sites) this.#sites.push(row);
    for (const [reason, id] of saved.shared) this.#shared.set(reason, id);
    return true;
  }

  /** (#7486) The run-time abort sites, by id. */
  sites(): readonly AbortSiteRow[] {
    return [...this.#sites];
  }

  /** The functions that got the abort body, in source order. */
  rows(): readonly AbortBodyRow[] {
    return [...this.#rows]
      .sort(([a], [b]) => a.getSourceFile().fileName.localeCompare(b.getSourceFile().fileName) || a.pos - b.pos)
      .map(([, row]) => row);
  }
}
