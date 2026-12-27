// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9897) Whether two builds made the same function. */
import { rememberedByFunction } from "../analysis/function-answers.js";
import { forEachBodyInstruction } from "../core/node-questions.js";
import type { AllocSiteId, IrFunction } from "../core/nodes.js";
import { IR_CLASS_SHAPE_CELL } from "../core/types.js";

/** The allocation sites of one build by those of another, each with one partner. */
export class SitePairs {
  readonly #now = new Map<AllocSiteId, AllocSiteId>();
  readonly #before = new Map<AllocSiteId, AllocSiteId>();

  /** Whether the two may stand for each other. */
  fit(before: AllocSiteId, now: AllocSiteId): boolean {
    return (this.#now.get(before) ?? now) === now && (this.#before.get(now) ?? before) === before;
  }

  add(before: AllocSiteId, now: AllocSiteId): void {
    this.#now.set(before, now);
    this.#before.set(now, before);
  }

  has(before: AllocSiteId): boolean {
    return this.#now.has(before);
  }

  [Symbol.iterator](): Iterator<[before: AllocSiteId, now: AllocSiteId]> {
    return this.#now[Symbol.iterator]();
  }
}

/**
 * The sites of `before` and `now` in pairs, if the two functions differ in nothing else: a site is a running number
 * over the whole program. The order of the fields counts too, because a pass may compare instructions as text.
 */
export function pairedSites(before: IrFunction, now: IrFunction): SitePairs | undefined {
  const pairs = new SitePairs();
  /** Only the shapes of classes lead back to themselves. */
  const shapes = new Map<object, object>();
  const same = (one: unknown, other: unknown): boolean => {
    if (Object.is(one, other)) return true;
    if (typeof one !== "object" || typeof other !== "object" || one === null || other === null) return false;
    if (Array.isArray(one))
      return (
        Array.isArray(other) && one.length === other.length && one.every((part, index) => same(part, other[index]))
      );
    if (Object.getPrototypeOf(one) !== Object.prototype || Object.getPrototypeOf(other) !== Object.prototype)
      return false;
    if (IR_CLASS_SHAPE_CELL in one) {
      if (shapes.get(one) === other) return true;
      shapes.set(one, other);
    }
    return sameFields(one as Fields, other as Fields);
  };
  const sameFields = (one: Fields, other: Fields): boolean => {
    const keys = Object.keys(one);
    const others = Object.keys(other);
    return (
      keys.length === others.length &&
      keys.every(
        (key, index) =>
          key === others[index] &&
          (key === "alloc" ? paired(one.alloc as AllocSiteId, other.alloc as AllocSiteId) : same(one[key], other[key])),
      )
    );
  };
  const paired = (one: AllocSiteId | undefined, other: AllocSiteId | undefined): boolean => {
    if (one === undefined || other === undefined) return one === other;
    if (!pairs.fit(one, other)) return false;
    pairs.add(one, other);
    return true;
  };
  if (!same(before, now)) return undefined;
  // The functions may share objects, whose sites were not looked at.
  return sitesOf(before).every((site) => pairs.has(site) || paired(site, site)) ? pairs : undefined;
}

type Fields = Readonly<Record<string, unknown>>;

export const sitesOf = rememberedByFunction((fn: IrFunction): readonly AllocSiteId[] => {
  const sites: AllocSiteId[] = [];
  forEachBodyInstruction(fn, ({ alloc }) => {
    if (alloc !== undefined) sites.push(alloc);
  });
  return sites;
});
