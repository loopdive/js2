// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10433) A direct call already names its code. Its closure can be just an environment.
 * Give local functions one environment when they already retain each other, or capture
 * exactly the same bindings, or have the same escaping holders (#10570).
 * Each invocation of the declaring function gets a fresh one.
 */
import { orderEnvironments } from "./environment-order.js";
import { groupsOf } from "./environment-groups.js";
import { EnvironmentFields } from "./environment-fields.js";
import type { IrUnitId } from "../identity.js";
import type { AllocSiteRegistry } from "../alloc-registry.js";

import { mapDirectUses } from "../core/instruction-fields.js";
import {
  mapArray,
  type IrFunction,
  type IrInstr,
  type IrInstrClosureNew,
  type IrType,
  type IrValueId,
} from "../nodes.js";
import {
  ClosureUses,
  declarationsAtEntry,
  type LocalFunction,
  type Capture,
  type CellEdge,
  type OriginOf,
} from "./closure-uses.js";
import { forEachBodyInstruction } from "../core/node-questions.js";
import { deadCode } from "./dead-code.js";
import { withParentEnvironments, type SharedEnvironments } from "./parent-environments.js";
import { rewriteBlocks } from "./rewriting.js";

interface Layout {
  readonly fields: readonly IrType[];
  readonly indices: readonly (number | "self")[];
}

/** Plan using original instructions. An inner factory can itself own a group,
 * so finish planning every scope before editing any capture layout. */
class Environments {
  readonly reads = new Map<IrFunction, Map<IrValueId, IrValueId>>();
  readonly #aliases = new Map<IrFunction, Map<IrValueId, IrValueId>>();
  readonly #extra = new Map<IrInstrClosureNew, CellEdge>();
  readonly #omit = new Set<IrInstr>();
  readonly #batches: { owner: IrFunction; group: Capture[]; last: Capture }[] = [];
  readonly #shared = new Map<IrInstrClosureNew, IrInstrClosureNew>();
  readonly #values = new Map<IrInstrClosureNew, Map<IrValueId, { id: IrValueId | "self"; type: IrType }>>();

  plan(fn: IrFunction, locals: Map<IrValueId, LocalFunction>): IrFunction {
    const order = new Map<IrInstr, number>();
    const cells = new Map<IrValueId, number>();
    for (const i of fn.blocks[0]!.instrs) {
      order.set(i, order.size);
      if (i.kind === "refcell.new") cells.set(i.result!, order.size);
    }
    const groups = groupsOf(locals);
    const alias = new Map<IrValueId, IrValueId>();
    if (groups.length) this.#aliases.set(fn, alias);
    for (const group of groups) {
      const first = group.reduce((a, b) => (cells.get(a.cell)! < cells.get(b.cell)! ? a : b));
      for (const member of group) alias.set(member.cell, first.cell);
    }
    const batches = groups.concat([...locals.values()].filter((m) => !alias.has(m.cell)).map((m) => [m]));
    const targets = new Map<IrInstrClosureNew, LocalFunction>();
    for (const group of batches) {
      const last = group.reduce((a, b) => (order.get(a.make)! > order.get(b.make)! ? a : b));
      this.#batches.push({ owner: fn, group, last });
      for (const m of group) {
        targets.set(m.make, last);
        if (m !== last) this.#omit.add(m.store);
        if (m.privateCalls) for (const call of m.metadata) this.#omit.add(call);
      }
    }
    const scheduled = orderEnvironments(fn, locals, targets, order);
    const reads = new Map<IrValueId, IrValueId>();
    const needed = new Set<LocalFunction>();
    for (const member of locals.values()) {
      const source = targets.get(member.make)!;
      // Every owner read follows the entire declaration prefix. Capturing
      // an uninitialized binding is possible earlier, reading it is not.
      if (member.reads.has(fn)) {
        if (source.make.resultType?.kind === "closure") reads.set(member.cell, source.make.result!);
        else needed.add(source);
      }
      for (const edge of member.edges) {
        const holder = targets.get(edge.first)?.make ?? edge.first;
        // The declaration prefix dominates every later creation. Earlier
        // holders still need a cell. The source itself and private siblings
        // sharing its layout already have that closure as argument zero.
        if (source.make.resultType?.kind !== "closure" || (order.get(holder) ?? Infinity) < order.get(source.make)!) {
          needed.add(source);
          continue;
        }
        let values = this.#values.get(edge.make);
        if (!values) {
          this.#values.set(edge.make, (values = new Map()));
          this.#extra.set(edge.make, edge);
        }
        // Keep the actual closure reference across every level. On linear
        // memory a tagged JS value would need twice the storage.
        values.set(edge.cell, {
          id: edge.first !== edge.make ? edge.cell : holder === source.make ? "self" : source.make.result!,
          type: source.make.resultType,
        });
      }
    }
    if (reads.size) this.reads.set(fn, reads);
    for (const last of targets.values()) if (!needed.has(last)) this.#omit.add(last.store);
    return scheduled;
  }

  /** The bodies that run on one environment, where there are several. */
  get shared(): SharedEnvironments {
    const groups = this.#batches.filter(({ group }) => group.length > 1);
    return new Map(groups.map(({ group, last }) => [last.body.unitId, group.map(({ body }) => body.unitId)]));
  }

  finish(layouts: Map<IrFunction, Layout>): void {
    for (const { owner, group, last } of this.#batches) {
      if (group.length > 1 || this.#values.has(last.make)) this.#combine(owner, group, last, layouts);
      for (const m of group) this.#extra.delete(m.make);
    }
    for (const m of this.#extra.values()) this.#combine(m.owner, [m], m, layouts);
  }

  #combine(owner: IrFunction, group: Capture[], last: Capture, layouts: Map<IrFunction, Layout>): void {
    const fields = new EnvironmentFields();
    for (const member of group) {
      const { make, body } = member;
      const values = this.#values.get(make);
      const indices = make.captures.map((value, index) => {
        const forwarded = values?.get(value);
        if (forwarded?.id === "self") return "self" as const;
        const id = forwarded?.id ?? this.#aliases.get(owner)?.get(value) ?? value;
        return fields.indexOf(id, forwarded?.type ?? make.captureFieldTypes[index]!);
      });
      layouts.set(body, { fields: fields.types, indices });
    }
    this.#shared.set(last.make, { ...last.make, captures: fields.captures, captureFieldTypes: fields.types });
  }

  update(fn: IrFunction, i: IrInstr): IrInstr | undefined {
    if (this.#omit.has(i)) return undefined;
    if (i.kind === "closure.new") {
      const made = this.#shared.get(i);
      if (made) return made;
    }
    const aliases = this.#aliases.get(fn);
    return aliases ? mapDirectUses(i, (v) => aliases.get(v) ?? v) : i;
  }
}

/** A lifted body may in turn make a family of its own. Rewrite both views from the original instructions. */
function withEnvironments(
  fn: IrFunction,
  changes: Environments,
  layout: Layout | undefined,
  registry: AllocSiteRegistry,
  scheduled: IrFunction,
): IrFunction {
  // Nested closures receive the same typed reference. Only a read
  // of the binding needs the original JavaScript representation.
  const forward = changes.reads.get(fn) ?? new Map<IrValueId, IrValueId>();
  const self = fn.params[0]?.value;
  if (layout)
    forEachBodyInstruction(fn, (i) => {
      if (i.kind !== "closure.cap" || i.resultType?.kind !== "boxed") return;
      const at = layout.indices[i.index]!;
      if (at === "self") forward.set(i.result!, i.self);
      else if (layout.fields[at]?.kind === "closure") forward.set(i.result!, i.result!);
    });
  const blocks = rewriteBlocks(scheduled, (i, out) => {
    if (i.kind === "refcell.get" && forward.has(i.cell)) {
      const { cell, ...read } = i;
      out.push({ ...read, kind: "coerce.to_externref", value: forward.get(cell)! });
      return;
    }
    if (layout && i.kind === "closure.cap") {
      const index = layout.indices[i.index]!;
      if (index === "self") return;
      out.push({ ...i, index, resultType: forward.has(i.result!) ? layout.fields[index]! : i.resultType });
      return;
    }
    const next = changes.update(fn, i);
    if (!next) return;
    // A nested factory can outlive this call. Store the enclosing closure
    // in its new environment, not the nested function's own self.
    if (next.kind === "closure.new" && layout && self !== undefined)
      out.push(mapDirectUses(next, (id) => (forward.get(id) === self ? self : id)));
    else out.push(next);
  });
  const result = {
    ...fn,
    blocks,
    ...(layout && { closureSubtype: { ...fn.closureSubtype!, captureFieldTypes: layout.fields } }),
  };
  return deadCode(result, registry);
}

/** The bodies that are about to get versions, and where to note what became of them. */
export interface BeforeSplit {
  readonly candidates: ReadonlySet<IrUnitId>;
  readonly updates: Map<IrFunction, { body: IrFunction; forwarded: boolean }>;
}

/** What the functions of a program share, before they get versions. */
export const shareDirectEnvironments = (
  functions: readonly IrFunction[],
  registry: AllocSiteRegistry,
  validate: (fn: IrFunction) => IrFunction,
  originOf: OriginOf,
  beforeSplit: BeforeSplit,
): readonly IrFunction[] => sharing(functions, registry, validate, originOf, beforeSplit).functions;

/** The final environments of all functions: no version will need one as it is. */
export function settleEnvironments(
  functions: readonly IrFunction[],
  registry: AllocSiteRegistry,
  validate: (fn: IrFunction) => IrFunction,
  originOf: OriginOf,
): readonly IrFunction[] {
  const direct = sharing(functions, registry, validate, originOf);
  return withParentEnvironments(direct.functions, direct.shared, registry, validate, originOf);
}

function sharing(
  functions: readonly IrFunction[],
  registry: AllocSiteRegistry,
  validate: (fn: IrFunction) => IrFunction,
  originOf: OriginOf,
  beforeSplit?: BeforeSplit,
): { readonly functions: readonly IrFunction[]; readonly shared: SharedEnvironments } {
  const owners = new Map<IrFunction, IrFunction>();
  const edits = new Environments();
  const layouts = new Map<IrFunction, Layout>();
  let uses: ClosureUses | undefined;
  for (const fn of functions) {
    const declarations = declarationsAtEntry(fn);
    // Forwarding also pays for one remaining declaration after a recursive
    // sibling has been resolved before parameter specialization.
    if (!declarations.length) continue;
    const locals = new Map<IrValueId, LocalFunction>();

    for (const decl of declarations) {
      // A dispatcher will pass each capture to two different bodies. Only
      // resolve a recursive binding here if its own body is about to split.
      if (beforeSplit) {
        const ref = decl.make.liftedFunc.binding;
        if (ref.kind !== "unit" || !beforeSplit.candidates.has(ref.unitId) || !decl.make.captures.includes(decl.cell))
          continue;
      }
      uses ??= new ClosureUses(functions, originOf);
      const local = uses.inspect(fn, decl);
      if (!local) continue;
      // Keep all cross-function layout choices until signatures are final.
      if (beforeSplit && (local.privateCalls || local.edges.some((e) => e.first !== decl.make))) continue;
      locals.set(local.cell, local);
    }
    if (!locals.size) continue;
    owners.set(fn, edits.plan(fn, locals));
  }
  edits.finish(layouts);
  const own = mapArray(functions, (fn) => {
    const layout = layouts.get(fn);
    if (!layout && !owners.has(fn)) return fn;
    const body = validate(withEnvironments(fn, edits, layout, registry, owners.get(fn) ?? fn));
    beforeSplit?.updates.set(fn, { body, forwarded: layout?.indices.includes("self") === true });
    return body;
  });
  return { functions: own, shared: edits.shared };
}
