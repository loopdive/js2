// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The local and whole-program fixed point for value kinds and bounds. */
import type { IrValueId } from "../core/nodes.js";
import { KIND_ORDER, type CarrierKind } from "./dynamic-value-kinds.js";

export type Kinds = readonly CarrierKind[];
export type KindFilter = (kind: CarrierKind) => boolean;
/** Bounds for finite Number values or the UTF-16 length of a string. */
type Bounds = { readonly min: number; readonly max: number };
export type Fact = { readonly kinds: Kinds; readonly bounds?: Bounds };
// The common case is one unconditional edge. Store just its destination.
type Flow = number | { readonly target: number; readonly accepts?: KindFilter; readonly next?: Flow };

export interface KnownKinds {
  readonly kindsOf: (value: IrValueId) => Kinds;
  readonly learn: (value: IrValueId, kinds: Kinds) => void;
  readonly boundsOf: (value: IrValueId) => Bounds | undefined;
}

export const onlyKind = Object.fromEntries(KIND_ORDER.map((kind) => [kind, { kinds: [kind] }])) as unknown as Readonly<
  Record<CarrierKind, Fact>
>;

export const unionKinds = (a: Kinds, b: Kinds): Kinds =>
  KIND_ORDER.filter((kind) => a.includes(kind) || b.includes(kind));

// Values are numbered consecutively across the program. Allocate only the stretches
// we visit, including the extra nodes for slots discovered while building the graph.
const WIDTH = 256;
const JOIN = 1;
const STRING = 2;
const QUEUED = 4;
class Page {
  readonly facts = new Array<Fact | undefined>(WIDTH);
  readonly flags = new Uint8Array(WIDTH);
}

class Answers {
  readonly #pages: Page[] = [];
  readonly unknown: Fact;

  constructor(admitted: Kinds) {
    this.unknown = { kinds: admitted };
  }

  page(value: number): Page {
    return (this.#pages[Math.floor(value / WIDTH)] ??= new Page());
  }

  /** A string type supplies a fallback. It must not seed a join or erase inferred bounds. */
  factOf(value: number): Fact {
    const page = this.#pages[Math.floor(value / WIDTH)];
    const index = value % WIDTH;
    if (!page) return this.unknown;
    return page.facts[index] ?? (page.flags[index]! & STRING ? onlyKind.string : this.unknown);
  }

  forBody(offset: number): KnownKinds {
    const learned = new Map<IrValueId, Kinds>();
    return {
      kindsOf: (value) => learned.get(value) ?? this.factOf(offset + value).kinds,
      learn: (value, kinds) => learned.set(value, kinds),
      boundsOf: (value) => (learned.has(value) ? undefined : this.factOf(offset + value).bounds),
    };
  }
}

/** No new answer if the edge is impossible or the previous fact already includes it. */
function widen(
  source: Fact,
  accepts: KindFilter | undefined,
  previous: Fact | undefined,
  admitted: Kinds,
): Fact | undefined {
  const incoming = accepts ? source.kinds.filter(accepts) : source.kinds;
  if (!incoming.length) return;
  let kinds = previous?.kinds ?? incoming;
  if (previous && incoming.some((kind) => !kinds.includes(kind))) kinds = unionKinds(previous.kinds, incoming);
  if (kinds.length === admitted.length && kinds.every((kind, i) => kind === admitted[i])) kinds = admitted;
  let bounds: Bounds | undefined;
  if (kinds.length === 1 && source.bounds && (!previous || previous.bounds)) {
    bounds = previous?.bounds
      ? {
          min: Math.min(previous.bounds.min, source.bounds.min),
          max: Math.max(previous.bounds.max, source.bounds.max),
        }
      : source.bounds;
  }
  if (
    previous &&
    kinds === previous.kinds &&
    bounds?.min === previous.bounds?.min &&
    bounds?.max === previous.bounds?.max
  )
    return;
  return kinds === source.kinds && bounds === source.bounds ? source : { kinds, bounds };
}

export class KindGraph {
  readonly #answers: Answers;
  readonly #outgoing: (Flow | undefined)[][] = [];
  readonly #sources: number[] = [];

  constructor(admitted: Kinds) {
    this.#answers = new Answers(admitted);
  }

  seed(value: number, fact: Fact): void {
    this.#answers.page(value).facts[value % WIDTH] = fact;
  }

  stringType(value: number): void {
    this.#answers.page(value).flags[value % WIDTH]! |= STRING;
  }

  seedUnknown(value: number): void {
    this.seed(value, this.#answers.unknown);
  }

  join(value: number): void {
    this.#answers.page(value).flags[value % WIDTH]! |= JOIN;
  }

  edge(source: number, target: number, accepts?: KindFilter): void {
    const page = (this.#outgoing[Math.floor(source / WIDTH)] ??= new Array<Flow | undefined>(WIDTH));
    const index = source % WIDTH;
    const next = page[index];
    if (next === undefined) this.#sources.push(source);
    page[index] = next === undefined && !accepts ? target : { target, accepts, next };
  }

  #flow(source: number): Flow | undefined {
    return this.#outgoing[Math.floor(source / WIDTH)]?.[source % WIDTH];
  }

  solve(): (offset: number) => KnownKinds {
    const answers = this.#answers;
    let pending: number[] = [];
    // Only joins and analyzed calls start at bottom. The others contribute
    // the full domain when nothing more is known of them.
    for (const value of this.#sources) {
      const page = answers.page(value);
      const index = value % WIDTH;
      if (page.flags[index]! & JOIN && !page.facts[index]) continue;
      page.flags[index]! |= QUEUED;
      pending.push(value);
    }
    while (pending.length) {
      const batch = pending;
      pending = [];
      for (const value of batch) {
        // Clear first so a backedge can schedule this very value again.
        answers.page(value).flags[value % WIDTH]! &= ~QUEUED;
        const source = answers.factOf(value);
        let flow: Flow | undefined = this.#flow(value);
        while (flow !== undefined) {
          const target = typeof flow === "number" ? flow : flow.target;
          const accepts = typeof flow === "number" ? undefined : flow.accepts;
          flow = typeof flow === "number" ? undefined : flow.next;
          const { facts, flags } = answers.page(target);
          const index = target % WIDTH;
          const next = widen(source, accepts, facts[index], answers.unknown.kinds);
          if (!next) continue;
          facts[index] = next;
          if (!(flags[index]! & QUEUED) && this.#flow(target) !== undefined) {
            flags[index]! |= QUEUED;
            pending.push(target);
          }
        }
      }
    }
    // Visitors need the answers only. The edges can die before the first visit.
    return answers.forBody.bind(answers);
  }
}
