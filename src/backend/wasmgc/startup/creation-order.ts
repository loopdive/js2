// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { strongComponents } from "../../../shared/contracts/strong-components.js";
import type { GlobalDef } from "../../../wasm/model/module-records.js";
import { canWait, nullOf, type ObjectTypes, slotAt } from "./object-types.js";
import type { StartedHeap } from "./started-heap.js";

/** A slot whose object does not exist yet when its holder is made. */
export interface LateSlot {
  readonly holder: number;
  readonly position: number;
  readonly object: number;
}
/** Each object comes after the ones it refers to, except through the late slots. */
export interface CreationOrder {
  /** What must be there before the start function runs. */
  readonly constants: readonly number[];
  /** The constants that something outside them refers to. */
  readonly shared: readonly number[];
  readonly others: readonly number[];
  readonly late: readonly LateSlot[];
}

interface Edge {
  readonly target: number;
  readonly position: number;
  readonly waits: boolean;
}

/** Nothing when objects need each other in a circle and no slot of it can wait. */
export function creationOrder(
  heap: StartedHeap,
  program: readonly GlobalDef<unknown>[],
  types: ObjectTypes,
): CreationOrder | undefined {
  const edges = heap.objects.map(({ type, values }) =>
    values.flatMap((value, position): Edge[] =>
      value.kind === "object"
        ? [{ target: value.object, position, waits: canWait(slotAt(types.get(type)!, position)) }]
        : [],
    ),
  );
  const isConstant = constantObjects(heap, program, types, edges);
  const constants = ordered(isConstant, edges);
  const others = ordered(new Set([...edges.keys()].filter((object) => !isConstant.has(object))), edges);
  if (!constants || !others) return undefined;

  const made = new Set<number>();
  const shared = new Set<number>();
  const late: LateSlot[] = [];
  for (const holder of [...constants, ...others]) {
    for (const { target, position } of edges[holder]!) {
      const isLate = !made.has(target);
      if (isLate) late.push({ holder, position, object: target });
      if (isLate && isConstant.has(holder)) shared.add(holder);
      if ((isLate || !isConstant.has(holder)) && isConstant.has(target)) shared.add(target);
    }
    made.add(holder);
  }
  return { constants, shared: [...shared], others, late };
}

/** What a global needs that cannot be set later, and arrays that cannot be filled later. */
function constantObjects(
  { globals, objects }: StartedHeap,
  program: readonly GlobalDef<unknown>[],
  types: ObjectTypes,
  edges: readonly (readonly Edge[])[],
): ReadonlySet<number> {
  const constants = new Set<number>();
  for (const [index, value] of globals)
    if (value.kind === "object" && !canWait(program[index]!)) constants.add(value.object);
  objects.forEach(({ type }, object) => {
    const { kind, slots } = types.get(type)!;
    if (kind === "array" && nullOf(slots[0]!.type) && !canWait(slots[0]!)) constants.add(object);
  });
  // A set also visits what is added on the way.
  for (const object of constants) for (const { target, waits } of edges[object]!) if (!waits) constants.add(target);
  return constants;
}

function ordered(among: ReadonlySet<number>, edges: readonly (readonly Edge[])[]): number[] | undefined {
  const order: number[] = [];
  const targets = (object: number): number[] =>
    edges[object]!.flatMap(({ target }) => (among.has(target) ? [target] : []));
  for (const circle of strongComponents(among, targets)) {
    const members = new Set(circle);
    const needed = (object: number): number[] =>
      edges[object]!.flatMap(({ target, waits }) => (!waits && members.has(target) ? [target] : []));
    // The circle begins with what was found last. That refers to others the least, so few slots have to wait.
    for (const [object, ...others] of strongComponents(circle, needed)) {
      if (others.length) return undefined;
      order.push(object!);
    }
  }
  return order;
}
