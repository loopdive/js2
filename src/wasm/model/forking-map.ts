// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9288) A map from non-negative integers for facts that hold on one way through a function. A fork costs the
 * same whatever the map holds, and a join looks only at what the two ways changed since they parted: both share a tree of 32
 * branches per level, and a write copies the nodes on its path unless this map alone has them.
 */
const LEVEL_BITS = 5;
const WIDTH = 1 << LEVEL_BITS;
const LAST = WIDTH - 1;

/** The slots hold values on level 0 and nodes above it. Only the map with this `owner` may write them in place. */
interface Node {
  readonly owner: object;
  readonly slots: unknown[];
}

const emptySlots = (): unknown[] => new Array<unknown>(WIDTH).fill(undefined);

export class ForkingMap<V extends object> {
  private owner: object = {};

  private constructor(
    private root: Node | undefined,
    /** How far a key moves right for its slot in the root. */
    private shift: number,
  ) {}

  static empty<V extends object>(): ForkingMap<V> {
    return new ForkingMap<V>(undefined, 0);
  }

  get(key: number): V | undefined {
    if (key >>> this.shift >= WIDTH) return undefined;
    let node = this.root;
    for (let shift = this.shift; shift > 0 && node; shift -= LEVEL_BITS)
      node = node.slots[(key >>> shift) & LAST] as Node | undefined;
    return node?.slots[key & LAST] as V | undefined;
  }

  set(key: number, value: V): void {
    this.write(key, value);
  }

  delete(key: number): void {
    if (this.get(key) !== undefined) this.write(key, undefined);
  }

  fork(): ForkingMap<V> {
    this.share();
    return new ForkingMap<V>(this.root, this.shift);
  }

  /** The keys that both maps have: with the value they share, or else what `merge` makes of the two, if anything. */
  static joined<V extends object>(
    left: ForkingMap<V>,
    right: ForkingMap<V>,
    merge: (left: V, right: V) => V | undefined,
  ): ForkingMap<V> {
    const shift = Math.max(left.shift, right.shift);
    left.raise(shift);
    right.raise(shift);
    left.share();
    right.share();
    const out = new ForkingMap<V>(undefined, shift);
    const join = (a: Node, b: Node, level: number): Node | undefined => {
      const slots = emptySlots();
      let [isA, isB, isEmpty] = [true, true, true];
      for (let slot = 0; slot < WIDTH; slot++) {
        const [inA, inB] = [a.slots[slot], b.slots[slot]];
        let both: unknown;
        if (inA === inB) both = inA;
        else if (inA !== undefined && inB !== undefined)
          both = level > 0 ? join(inA as Node, inB as Node, level - LEVEL_BITS) : merge(inA as V, inB as V);
        slots[slot] = both;
        isA &&= both === inA;
        isB &&= both === inB;
        isEmpty &&= both === undefined;
      }
      if (isEmpty) return undefined;
      // An unchanged node stays shared, so the next join passes over it.
      return isA ? a : isB ? b : { owner: out.owner, slots };
    };
    if (left.root === right.root) out.root = left.root;
    else if (left.root && right.root) out.root = join(left.root, right.root, shift);
    return out;
  }

  /** Other maps have the nodes from here on, so the next write copies them. */
  private share(): void {
    this.owner = {};
  }

  private raise(shift: number): void {
    while (this.shift < shift) {
      if (this.root) {
        const slots = emptySlots();
        slots[0] = this.root;
        this.root = { owner: this.owner, slots };
      }
      this.shift += LEVEL_BITS;
    }
  }

  private own(node: Node | undefined): Node {
    if (node?.owner === this.owner) return node;
    return { owner: this.owner, slots: node ? node.slots.slice() : emptySlots() };
  }

  private write(key: number, value: V | undefined): void {
    let shift = this.shift;
    while (key >>> shift >= WIDTH) shift += LEVEL_BITS;
    this.raise(shift);
    let node = (this.root = this.own(this.root));
    for (; shift > 0; shift -= LEVEL_BITS) {
      const slot = (key >>> shift) & LAST;
      node = node.slots[slot] = this.own(node.slots[slot] as Node | undefined);
    }
    node.slots[key & LAST] = value;
  }
}
