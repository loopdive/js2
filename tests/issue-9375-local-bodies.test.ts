// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { AllocSiteRegistry } from "../src/ir/alloc-registry.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import type { IrFunction } from "../src/ir/core/nodes.js";
import { irVal } from "../src/ir/core/types.js";
import { createGvnCounters } from "../src/ir/passes/gvn-core.js";
import { localBodies, type LocalBodies } from "../src/ir/prepared-program/local-bodies.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const ids = createTestIrFunctionIdentityFactory("local-bodies");
function body(name: string) {
  const b = new IrFunctionBuilder(ids.next(name), []);
  b.openBlock();
  b.terminate({ kind: "return", values: [] });
  return b.finish();
}

const functions = ["first", "test", "middle", "print", "last"].map(body);
const type = irVal({ kind: "f64" });
interface Options {
  changed?: boolean;
  variant?: string;
  otherSite?: boolean;
  alias?: boolean;
  otherBody?: boolean;
}
function build(prior?: ReturnType<typeof source>, opts: Options = {}) {
  const current = source();
  if (opts.otherBody) current.functions[0] = body("replacement");
  if (prior) current.functions[1] = body("new test");
  const allocations = new AllocSiteRegistry();
  const a = allocations.fresh(opts.otherSite ? "extern" : "box", type);
  const b = allocations.fresh("box", type);
  const c = allocations.fresh("box", type);
  const finished = new WeakSet<IrFunction>();
  const counters = createGvnCounters();
  const calls: number[] = [];
  const run = (fn: IrFunction) => {
    const index = current.functions.indexOf(fn);
    calls.push(index);
    if (!index) allocations.retire(a);
    if (index === 1) {
      if (opts.alias) allocations.alias(b, c);
      else if (opts.changed) allocations.retire(b);
    }
    const result = { ...fn };
    counters.functions++;
    counters.merged += index;
    if (index % 2 === 0) finished.add(result);
    return result;
  };
  const output = localBodies(
    current.functions,
    opts.variant ?? "all",
    { allocations, finished, counters },
    run,
    current,
    prior,
  );
  expect(output.map((fn) => finished.has(fn))).toEqual([true, false, true, false, true]);
  expect(counters).toMatchObject({ functions: 5, merged: 10, poisoned: 0 });
  expect(allocations.resolve(a)).toBeNull();
  return { current, output, calls };
}
function source() {
  return {
    functions: functions.slice(),
    bounds: [{ index: 1 }, { index: 1 }],
    site: { index: 3 },
    locals: undefined as LocalBodies | undefined,
  };
}

it("replays only unchanged spans and restores counters, settled functions and retired sites", () => {
  const first = build();
  expect(first.calls).toEqual([0, 1, 2, 3, 4]);
  const next = build(first.current);
  expect(next.calls).toEqual([1, 3]);
  for (const i of [0, 2, 4]) expect(next.output[i]).toBe(first.output[i]);
  expect(build(next.current).calls).toEqual([1, 3]);
  expect(build(first.current, { otherBody: true }).calls).toEqual([0, 1, 3]);
});

it("checks options, initial site identities and every edited owner's effect on later bodies", () => {
  const { current } = build();
  expect(build(current, { variant: "off" }).calls).toEqual([0, 1, 2, 3, 4]);
  expect(build(current, { otherSite: true }).calls).toEqual([0, 1, 2, 3, 4]);
  const changed = build(current, { changed: true });
  expect(changed.calls).toEqual([1, 2, 3, 4]);
  expect(build(changed.current, { changed: true }).calls).toEqual([1, 3]);
  expect(build(current, { alias: true }).calls).toEqual([1, 2, 3, 4]);
});
