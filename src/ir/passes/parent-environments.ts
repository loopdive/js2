// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10920) A function that makes many closures copies into each of them what it has captured itself. An environment never
 * changes, so they can have all of it with one pointer:
 *
 *     function outer() { use(a, b, c); inner = () => a + b + c; }   // `inner` captures the environment of `outer`
 *
 * As in other engines, `inner` then keeps alive what only `outer` needs.
 */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { functionContents } from "../analysis/function-contents.js";
import { suspendsFunction } from "../core/node-questions.js";
import type { IrUnitId } from "../identity.js";
import {
  mapArray,
  type IrFunction,
  type IrInstr,
  type IrInstrClosureCap,
  type IrInstrClosureNew,
  type IrType,
  type IrValueId,
} from "../nodes.js";
import { preparedIrTypeKey } from "../program/abi-signatures.js";
import { ClosureUses, type OriginOf } from "./closure-uses.js";
import { deadCode } from "./dead-code.js";
import { EnvironmentFields } from "./environment-fields.js";
import { withAtEntry } from "./function-versions.js";
import { NewValues } from "./new-values.js";
import { rewriteBlocks } from "./rewriting.js";

type Environment = NonNullable<IrInstrClosureCap["environment"]>;

/** Fewer values of an environment are captured themselves: reading them takes one more step. */
const MIN_VALUES = 2;

/** Where a body finds what it captured: in its own environment, or in the one that `pointer` of it refers to. */
interface Place {
  readonly index: number;
  readonly outer?: { readonly pointer: number; readonly environment: Environment };
}

interface Layout {
  readonly fields: readonly IrType[];
  readonly captures: readonly IrValueId[];
  readonly places: readonly Place[];
}

/** The bodies that run on the same environment, by the one that its `closure.new` names. */
export type SharedEnvironments = ReadonlyMap<IrUnitId, readonly IrUnitId[]>;

export function withParentEnvironments(
  functions: readonly IrFunction[],
  shared: SharedEnvironments,
  registry: AllocSiteRegistry,
  validate: (fn: IrFunction) => IrFunction,
  originOf: OriginOf,
): readonly IrFunction[] {
  const current = new Map(functions.map((fn) => [fn.unitId, fn]));
  const made = new Map<IrUnitId, readonly Made[]>();
  const makers = new Map<IrUnitId, IrUnitId>();
  for (const [unit, makes] of makesByUnit(functions, shared, new ClosureUses(functions, originOf))) {
    made.set(unit, makes);
    for (const body of makes.flatMap(({ bodies }) => bodies)) makers.set(body, unit);
  }
  const visited = new Set<IrUnitId>();
  /** The environment of a function is final once the one that makes it is done. */
  const visit = (unit: IrUnitId): void => {
    const makes = made.get(unit);
    if (!makes || visited.has(unit)) return;
    visited.add(unit);
    const maker = makers.get(unit);
    if (maker !== undefined) visit(maker);
    const fn = current.get(unit)!;
    const reads = new Map(
      functionContents(fn)
        .ofKind("closure.cap")
        .map((read) => [read.result!, read]),
    );
    const layouts = new Map<IrInstr, Layout>();
    for (const { make, bodies } of makes) {
      const layout = layoutOf(make, fn.closureSubtype!, reads);
      if (!layout) continue;
      layouts.set(make, layout);
      for (const body of bodies) current.set(body, onLayout(current.get(body)!, layout));
    }
    if (layouts.size > 0) current.set(unit, withLayouts(fn, layouts));
  };
  for (const unit of made.keys()) visit(unit);
  return mapArray(functions, (fn) => {
    const next = current.get(fn.unitId)!;
    return next === fn ? fn : validate(deadCode(next, registry));
  });
}

/** A closure whose environment can get another layout, and the bodies that run on it. */
interface Made {
  readonly make: IrInstrClosureNew;
  readonly bodies: readonly IrUnitId[];
}

/** What the functions with an environment of their own make. */
const makesByUnit = (
  functions: readonly IrFunction[],
  shared: SharedEnvironments,
  uses: ClosureUses,
): (readonly [IrUnitId, readonly Made[]])[] =>
  functions
    .filter((fn) => fn.closureSubtype && !suspendsFunction(fn) && !fn.asyncRuntime)
    .map((fn) => {
      const makes = functionContents(fn).ofKind("closure.new");
      return [
        fn.unitId,
        makes.flatMap((make) => {
          const body = uses.bodyOf(make)?.unitId;
          return body === undefined ? [] : [{ make, bodies: shared.get(body) ?? [body] }];
        }),
      ] as const;
    });

/** What `make` captures instead, if enough of it is in an environment that its maker has. */
function layoutOf(
  make: IrInstrClosureNew,
  own: Environment,
  reads: ReadonlyMap<IrValueId, IrInstrClosureCap>,
): Layout | undefined {
  const readAt = (at: number): IrInstrClosureCap | undefined => {
    const read = reads.get(make.captures[at]!);
    const field = read && (read.environment ?? own).captureFieldTypes[read.index];
    return field && preparedIrTypeKey(field) === preparedIrTypeKey(make.captureFieldTypes[at]!) ? read : undefined;
  };
  const counts = new Map<IrValueId, number>();
  make.captures.forEach((_, at) => {
    const from = readAt(at)?.self;
    if (from !== undefined) counts.set(from, (counts.get(from) ?? 0) + 1);
  });
  if (![...counts.values()].some((count) => count >= MIN_VALUES)) return undefined;
  const fields = new EnvironmentFields();
  const places = make.captures.map((value, at): Place => {
    const read = readAt(at);
    if (!read || counts.get(read.self)! < MIN_VALUES)
      return { index: fields.indexOf(value, make.captureFieldTypes[at]!) };
    const { signature, captureFieldTypes } = read.environment ?? own;
    const pointer = fields.indexOf(read.self, { kind: "closure", signature });
    return { index: read.index, outer: { pointer, environment: { signature, captureFieldTypes } } };
  });
  return { fields: fields.types, captures: fields.captures, places };
}

const withLayouts = (fn: IrFunction, layouts: ReadonlyMap<IrInstr, Layout>): IrFunction => ({
  ...fn,
  blocks: rewriteBlocks(fn, (instr, out) => {
    const layout = layouts.get(instr);
    out.push(layout ? ({ ...instr, captures: layout.captures, captureFieldTypes: layout.fields } as IrInstr) : instr);
  }),
});

/** The body `fn` on an environment of `layout`. */
function onLayout(fn: IrFunction, { fields, places }: Layout): IrFunction {
  const self = fn.params[0]!.value;
  const fresh = new NewValues(fn.valueCount);
  const pointers = new Map<number, IrInstrClosureCap>();
  const pointerTo = ({ pointer }: NonNullable<Place["outer"]>, site: IrInstr["site"]): IrValueId => {
    let read = pointers.get(pointer);
    if (!read) {
      read = { kind: "closure.cap", self, index: pointer, result: fresh.next(), resultType: fields[pointer]!, site };
      pointers.set(pointer, read);
    }
    return read.result!;
  };
  const blocks = rewriteBlocks(fn, (instr, out) => {
    if (instr.kind !== "closure.cap" || instr.self !== self) return void out.push(instr);
    const { index, outer } = places[instr.index]!;
    out.push(
      outer
        ? { ...instr, self: pointerTo(outer, instr.site), index, environment: outer.environment }
        : { ...instr, index },
    );
  });
  return {
    ...fn,
    blocks: withAtEntry(blocks, [...pointers.values()]),
    valueCount: fresh.valueCount,
    closureSubtype: { ...fn.closureSubtype!, captureFieldTypes: fields },
  };
}
