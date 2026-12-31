// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Lets compiled code run loops and calls of a session. */
import type { Tier } from "../../staged/evaluator.js";
import type { Scope } from "../../staged/scope.js";
import type { FunctionObject } from "../../staged/values.js";
import type { Node } from "../../syntax.js";
import { callEntry, type Source } from "./entries.js";
import { Passes } from "./passes.js";
import { Site, type Speed, type TierHost } from "./site.js";
import { Failed, type Run } from "./unit.js";

/** How long the compiler takes for a loop, in milliseconds, as long as no loop has shown it. */
const COMPILE_TIME = 60;

export class CompilingTier implements Tier {
  private readonly sites = new WeakMap<object, Site>();
  /** Code that has already taken as long as the compiler would take is likely to go on. */
  private readonly speed: Speed = { compileTime: COMPILE_TIME };

  constructor(private readonly host: TierHost) {}

  private site(key: object, code: Node): Site {
    let site = this.sites.get(key);
    if (!site) this.sites.set(key, (site = new Site(this.host, this.speed, code)));
    return site;
  }

  watch: Tier["watch"] = (at, scope, { items, range }, depth) => {
    const site = this.site(at, at);
    if (site.isOff || scope.module.isLibrary) return undefined;
    const source: Source = range ? (range.step === 1 ? "next numbers" : "range") : items ? "items" : "while";
    return new Passes(site, at, { scope, items }, source, range, depth);
  };

  call: Tier["call"] = (callee, scope, depth, at, interpret) => {
    const site = this.site(callee.body, callee.definition);
    if (site.isRefused || scope.module.isLibrary) return interpret();
    site.calls++;
    const needsStack = site.needsStack(depth);
    if (needsStack || (!site.isOff && site.isHot && site.calls > 1)) {
      const run = called(site, callee, scope, depth);
      if (run) return run.result;
      site.isStuck ||= needsStack;
    }
    if (site.isTimed) return interpret();
    site.isTimed = true;
    const began = performance.now();
    try {
      return interpret();
    } finally {
      site.isTimed = site.isStuck = false;
      site.spent += performance.now() - began;
      site.timed++;
    }
  };
}

function called(site: Site, callee: FunctionObject, scope: Scope, depth: number): Run | undefined {
  const run = site.run({
    entryWith: (dependencies) => callEntry(callee, scope, dependencies),
    values: { scope },
    depth,
    count: 1,
    args: [],
  });
  if (!(run instanceof Failed)) return run;
  site.hasFailed(run);
  return undefined;
}
