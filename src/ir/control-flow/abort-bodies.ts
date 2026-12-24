// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7354 U) Abort bodies. Under the `unlowerableBodies` policy of the Prepared producer, a function whose body the
// path cannot lower gets a body that is the run-time abort, instead of the compile-time refusal of the whole program:
// a program that never calls the function compiles and runs, one that calls it ends there.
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
//
// (#8402) The physical plan refuses after every body is lowered, optimized and inlined: an intrinsic without a provider
// body (`math.cosh`). It belongs to the function whose own lowered body holds the intrinsic, not to one it was inlined
// into; a body lifted out of another (a generator's) is written in the source function its parent names
// (`sourceFunctionOf`). The driver prepares the program again with that owner's abort body (`adopt`). Deciding after
// the optimizer keeps every program whose call of such an intrinsic is dead.

import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IntrinsicId } from "../intrinsics.js";
import { forEachInstrDeep, type IrFunction } from "../nodes.js";
import { emitThrowNativeError } from "../realm/throw-reference-error.js";
import type { AbortAnswer } from "../program/dynamic-value-chains.js";
import type { IntrinsicGap } from "../program/prepared-contracts.js";
import { IrUnsupportedError } from "../outcomes.js";
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import type { IrDerivedUnitProvenance, IrUnitId } from "../identity.js";
import { nearestKnownUnit } from "../../shared/contracts/identity-values.js";
import { unsupportedReason } from "../../shared/unsupported-directive.js";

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
  readonly place?: SourcePlace;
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

/** Where each refusal was raised: the innermost node that was being lowered or legalized. */
const origins = new WeakMap<IrUnsupportedError, ts.Node>();

/**
 * `error` with its origin `node` (raised while lowering or legalizing it), unless a node inside `node` is it already.
 * Anything but a named refusal passes through untouched: an invariant is never absorbed.
 */
export function ownRefusal(error: unknown, node: ts.Node | undefined): unknown {
  if (error instanceof IrUnsupportedError && node !== undefined && !origins.has(error)) origins.set(error, node);
  return error;
}

/** `lower()`, whose named refusals originate in `node` (see {@link ownRefusal}). */
export function owningRefusals<T>(node: ts.Node, lower: () => T): T {
  try {
    return lower();
  } catch (error) {
    throw ownRefusal(error, node);
  }
}

function holdsIntrinsic(fn: IrFunction, intrinsic: IntrinsicId): boolean {
  let held = false;
  for (const block of fn.blocks)
    for (const instr of block.instrs)
      forEachInstrDeep(instr, (i) => {
        held ||= i.kind === "intrinsic" && i.id === intrinsic;
      });
  return held;
}

/** (#9063) Refuse the body of `fn` where the source itself says that it stands for something unsupported. */
export function refuseUnsupportedBody(fn: ts.FunctionLikeDeclaration): void {
  const reason = unsupportedReason(fn.body);
  if (reason)
    throw ownRefusal(new IrUnsupportedError("body-shape-rejected", "build", `ir/abort-bodies: ${reason}`), fn);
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
  protected readonly refusals = new Map<ts.Node, IrUnsupportedError>();
  readonly #rows = new Map<ts.Node, AbortBodyRow>();
  /** (#8402) Every function as it was lowered, with the source function its body is written in, if any. */
  readonly #lowered = new Map<IrUnitId, { readonly fn: IrFunction; readonly source: ts.Node | undefined }>();
  readonly #sites: AbortSiteRow[] = [];
  /** (#7732) The ids of the program's shared sites, by reason. */
  readonly #shared = new Map<string, number>();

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
  protected refuse(owner: ts.Node, error: IrUnsupportedError): void {
    this.refusals.set(owner, error);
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

  /** Record a unit's lowered `functions`, and name the rows of those that got the abort body. */
  report(functions: readonly IrFunction[], sourceOf: (unit: IrUnitId) => ts.Node | undefined): void {
    for (const fn of functions) {
      const node = sourceOf(fn.unitId);
      this.#lowered.set(fn.unitId, { fn, source: node });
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
   * (#8402) The physical plan's `gaps` become the refusals of the functions that own them (see the header). Whether any
   * did: the program must then be prepared again, which this record is reset for. A function a pass derived after
   * lowering (a generator's state) holds what the lowered one it descends from (`derivedUnits`) held.
   */
  adopt(
    gaps: readonly IntrinsicGap[],
    derivedUnits: readonly Pick<IrDerivedUnitProvenance, "id" | "parentId">[],
  ): boolean {
    let adopted = false;
    const loweredOf = nearestKnownUnit(derivedUnits, this.#lowered);
    for (const { unitId, intrinsic, detail } of gaps) {
      const lowered = loweredOf(unitId);
      if (!lowered?.source || !holdsIntrinsic(lowered.fn, intrinsic)) continue;
      const owner = this.ownerOf(lowered.source, undefined);
      if (!owner) continue;
      this.refuse(owner, new IrUnsupportedError("body-shape-rejected", "build", detail));
      adopted = true;
    }
    if (!adopted) return false;
    this.#lowered.clear();
    this.#rows.clear();
    this.#sites.length = 0;
    this.#shared.clear();
    return true;
  }

  /**
   * (#7486) The id of a new run-time abort site in `fn` with `reason`, or (#7732) where `shared`, the program's one site
   * with `reason` (named by the function that minted it): an abort every site of an operation kind takes alike.
   */
  site(fn: IrFunction, reason: string, shared = false, source?: ts.Node): AbortAnswer {
    const known = shared ? this.#shared.get(reason) : undefined;
    const id = known ?? this.#sites.push(this.siteRow(fn, reason, shared ? undefined : source)) - 1;
    if (shared) this.#shared.set(reason, id);
    return this.answerAt(id, this.#sites[id]!);
  }

  /** The row of a new site in `fn`, whose body is written in `source`. */
  protected siteRow(fn: IrFunction, reason: string, _source: ts.Node | undefined): AbortSiteRow {
    return { name: fn.name, detail: reason };
  }

  /** What the site `id`, whose row is `_row`, does. */
  protected answerAt(id: number, _row: AbortSiteRow): AbortAnswer {
    return id;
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
