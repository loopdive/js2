// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10433) A direct call already names its code. Its closure can be just an environment.
 * Give local functions one environment when they already retain each other, or capture
 * exactly the same bindings. Each invocation of the declaring function gets a fresh one.
 */
import { strongComponents } from "../../shared/contracts/strong-components.js";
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
import { preparedIrTypeKey, signatureKey } from "../program/abi-signatures.js";
import { ClosureUses, declarationsAtEntry, type LocalFunction } from "./closure-uses.js";
import { deadCode } from "./dead-code.js";
import { rewriteBlocks } from "./rewriting.js";

/** Each body names the layout in its contract. Bound the total cost of describing the enlarged layouts. */
const MAX_FIELDS = 128;

function groupsOf(locals: Map<IrValueId, LocalFunction>): LocalFunction[][] {
  const edges = ({ make }: LocalFunction) => make.captures.flatMap((value) => locals.get(value) ?? []);
  const groups = new Map<string, LocalFunction[]>();
  const ready: LocalFunction[][] = [];
  for (const component of strongComponents(locals.values(), edges)) {
    for (const member of component) {
      if (!member.privateCalls || member.make.captures.length > MAX_FIELDS) continue;
      const lifetime = component.length > 1 ? component[0]!.cell : member.make.captures;
      const key = JSON.stringify([signatureKey(member.make.signature), lifetime]);
      const group = groups.get(key) ?? [];
      group.push(member);
      groups.set(key, group);
    }
  }
  for (const group of groups.values()) {
    let members: LocalFunction[] = [];
    let fields = 0;
    for (const member of group) {
      if (fields + member.make.captures.length > MAX_FIELDS) {
        if (members.length > 1) ready.push(members);
        members = [];
        fields = 0;
      }
      fields += member.make.captures.length;
      members.push(member);
    }
    if (members.length > 1) ready.push(members);
  }
  return ready;
}

interface Layout {
  readonly fields: readonly IrType[];
  readonly indices: readonly number[];
}

/** One store to the earliest cell, at the last creation where all capture operands are in scope. */
class Environments {
  readonly #alias = new Map<IrValueId, IrValueId>();
  readonly #omit = new Set<IrInstr>();
  readonly #shared = new Map<IrInstrClosureNew, IrInstrClosureNew>();
  readonly #rename = (value: IrValueId) => this.#alias.get(value) ?? value;

  constructor(fn: IrFunction, groups: LocalFunction[][], layouts: Map<IrFunction, Layout>) {
    const order = new Map<IrValueId, number>();
    for (const i of fn.blocks[0]!.instrs) if (i.result !== null) order.set(i.result, order.size);
    for (const group of groups) {
      const first = group.reduce((a, b) => (order.get(a.cell)! < order.get(b.cell)! ? a : b));
      for (const member of group) this.#alias.set(member.cell, first.cell);
    }
    for (const group of groups) {
      const last = group.reduce((a, b) => (order.get(a.make.result!)! > order.get(b.make.result!)! ? a : b));
      this.#combine(group, last, layouts);
    }
  }

  #combine(group: LocalFunction[], last: LocalFunction, layouts: Map<IrFunction, Layout>): void {
    const fields: IrType[] = [];
    const captures: IrValueId[] = [];
    const positions = new Map<IrValueId, number>();
    for (const member of group) {
      const { make, body, store, metadata } = member;
      if (member !== last) this.#omit.add(store);
      for (const call of metadata) this.#omit.add(call);
      const indices = make.captures.map((value, index) => {
        const id = this.#rename(value);
        let at = positions.get(id);
        if (at === undefined || preparedIrTypeKey(fields[at]!) !== preparedIrTypeKey(make.captureFieldTypes[index]!)) {
          at = fields.length;
          positions.set(id, at);
          captures.push(id);
          fields.push(make.captureFieldTypes[index]!);
        }
        return at;
      });
      layouts.set(body, { fields, indices });
    }
    this.#shared.set(last.make, { ...last.make, captures, captureFieldTypes: fields });
  }

  update(i: IrInstr): IrInstr | undefined {
    if (this.#omit.has(i)) return undefined;
    if (i.kind === "closure.new") {
      const made = this.#shared.get(i);
      if (made) return made;
    }
    return mapDirectUses(i, this.#rename);
  }
}

/** A lifted body may in turn make a family of its own. Rewrite both views from the original instructions. */
function withEnvironments(
  fn: IrFunction,
  changes: Environments | undefined,
  layout: Layout | undefined,
  registry: AllocSiteRegistry,
): IrFunction {
  const blocks = rewriteBlocks(fn, (i, out) => {
    if (layout && i.kind === "closure.cap") {
      out.push({ ...i, index: layout.indices[i.index]! });
      return;
    }
    const next = changes ? changes.update(i) : i;
    if (next) out.push(next);
  });
  const result = {
    ...fn,
    blocks,
    ...(layout && { closureSubtype: { ...fn.closureSubtype!, captureFieldTypes: layout.fields } }),
  };
  return changes ? deadCode(result, registry) : result;
}

export function shareDirectEnvironments(
  functions: readonly IrFunction[],
  registry: AllocSiteRegistry,
  validate: (fn: IrFunction) => IrFunction,
): readonly IrFunction[] {
  const owners = new Map<IrFunction, Environments>();
  const layouts = new Map<IrFunction, Layout>();
  let uses: ClosureUses | undefined;
  for (const fn of functions) {
    const declarations = declarationsAtEntry(fn);
    if (declarations.length < 2) continue;
    uses ??= new ClosureUses(functions);
    const locals = new Map<IrValueId, LocalFunction>();
    for (const decl of declarations) {
      const local = uses.inspect(fn, decl);
      if (local) locals.set(local.cell, local);
    }
    const groups = groupsOf(locals);
    if (groups.length) owners.set(fn, new Environments(fn, groups, layouts));
  }
  if (!owners.size) return functions;
  return mapArray(functions, (fn) => {
    const layout = layouts.get(fn);
    const changes = owners.get(fn);
    return layout || changes ? validate(withEnvironments(fn, changes, layout, registry)) : fn;
  });
}
