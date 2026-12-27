// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9897) A build after an edit starts from the last one and answers what a fresh build answers. */
import { setImmediate } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { AllocSiteRegistry } from "../src/ir/analysis/alloc-registry.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import type { IrFunction } from "../src/ir/core/nodes.js";
import { createGvnCounters } from "../src/ir/passes/gvn-core.js";
import { newAllocations, rebuild, rememberBuilds } from "../src/ir/rebuild/last-build.js";
import { pairedSites } from "../src/ir/rebuild/same-function.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const checksItself = preparedValidationEnabled();

afterEach(() => {
  rememberBuilds(false);
  setPreparedValidation(checksItself);
});

const PROGRAM = `
class Point { constructor(x, y) { this.x = x; this.y = y; } sum() { return this.x + this.y; } }
function points(n) { const list = []; for (let i = 0; i < n; i++) list[i] = new Point(i, 0 / 0); return list; }
function text(n) { let s = "$i0"; for (let i = 0; i < n; i++) s = "a" + "b" + s; return s.length; }
function each(list, f) { let r = 0; for (const item of list) r += f(item); return r; }
export function run() { return text(3) + each(points(2), (p) => p.x) + [1, 2, 3].map((n) => n * 2).length; }`;

const EDITS: Record<string, string> = {
  "a line above": `// a comment\n${PROGRAM}`,
  "another constant": PROGRAM.replace("text(3)", "text(4)"),
  "another allocation in front": PROGRAM.replace("const list = [];", "const list = []; const two = [n, n];"),
  "a new function in front": `function first(a) { return [a, "x" + a]; }\n${PROGRAM}export const f = first(1);`,
  "a function without its loop": PROGRAM.replace(/for \(let i = 0; i < n; i\+\+\) s = /, "s = "),
  "what it was before": PROGRAM,
};

async function build(source: string, target?: "linear"): Promise<Uint8Array> {
  await setImmediate(); // A build holds the thread for seconds, and the test runner has to hear from it in between.
  const result = await compile(source, { ir: true, fileName: "input.js", skipSemanticDiagnostics: true, target });
  expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
  return result.binary;
}

describe("#9897 a build after an edit", () => {
  const fresh = new Map<string, Uint8Array>();
  for (const [target, checks] of [
    [undefined, true],
    [undefined, false],
    ["linear", false],
  ] as const)
    it(`gives the bytes of a fresh build (${target ?? "standalone"}, ${checks ? "with" : "without"} self-checks)`, async () => {
      for (const [edit, source] of Object.entries(EDITS)) {
        const key = `${target} ${edit}`;
        if (!fresh.has(key)) fresh.set(key, await build(source, target));
      }
      setPreparedValidation(checks);
      rememberBuilds(true);
      await build(PROGRAM, target);
      for (const [edit, source] of Object.entries(EDITS))
        expect(Buffer.compare(await build(source, target), fresh.get(`${target} ${edit}`)!), edit).toBe(0);
    }, 300_000);
});

describe("#9897 functions of the last build", () => {
  const identity = createTestIrFunctionIdentityFactory("issue-9897").next("f");
  /** `f`, which makes `texts` strings, in a program with `others` allocations in front of it. */
  function program(others: number, texts: readonly string[]) {
    const allocations = newAllocations();
    for (let i = 0; i < others; i++) allocations.fresh("string", { kind: "string" });
    const builder = new IrFunctionBuilder(identity, [{ kind: "string" }], false, allocations);
    builder.openBlock();
    const values = texts.map((text) => builder.emitStringConst(text));
    builder.terminate({ kind: "return", values: [values.at(-1)!] });
    const state = { allocations, counters: createGvnCounters(), finished: new Set<IrFunction>() };
    return { fn: builder.finish(), allocations, steps: rebuild("", state) };
  }
  const sitesOf = (fn: IrFunction) => fn.blocks[0]!.instrs.map(({ alloc }) => alloc!);

  it("take the place of the same ones, with their sites, and the steps know them", () => {
    setPreparedValidation(false);
    rememberBuilds(true);
    let runs = 0;
    const retireFirst = (allocations: AllocSiteRegistry) => (fn: IrFunction) => {
      runs++;
      allocations.retire(sitesOf(fn)[0]!);
      return { ...fn, exported: true };
    };
    const first = program(0, ["a", "b"]);
    const [handed] = first.steps.handOn("here", [first.fn]);
    expect(handed).toBe(first.fn);
    const result = first.steps.once("step", retireFirst(first.allocations))(handed!);
    first.steps.finish();

    const second = program(3, ["a", "b"]);
    expect(sitesOf(second.fn)).not.toEqual(sitesOf(first.fn));
    const [again] = second.steps.handOn("here", [second.fn]);
    expect(again).toBe(first.fn);
    for (const [index, site] of sitesOf(second.fn).entries())
      expect(second.allocations.resolve(site)?.id).toBe(sitesOf(first.fn)[index]);
    expect(second.steps.once("step", retireFirst(second.allocations))(again!)).toBe(result);
    expect(runs).toBe(1);
    expect(second.allocations.resolve(sitesOf(first.fn)[0]!)).toBeNull();
    expect(second.allocations.resolve(sitesOf(first.fn)[1]!)?.kind).toBe("string");
    second.steps.finish();

    const third = program(0, ["a", "c"]);
    expect(third.steps.handOn("here", [third.fn])[0]).toBe(third.fn);
  });

  it("stay away from a program that numbers its sites on its own", () => {
    rememberBuilds(true);
    const first = program(0, ["a"]);
    first.steps.handOn("here", [first.fn]);
    first.steps.finish();
    const allocations = new AllocSiteRegistry();
    allocations.fresh("string", { kind: "string" });
    const state = { allocations, counters: createGvnCounters(), finished: new Set<IrFunction>() };
    const copy = { ...first.fn };
    expect(rebuild("", state).handOn("here", [copy])[0]).toBe(copy);
  });

  it("are the same only if every value is, and their sites pair up", () => {
    const { fn } = program(0, ["a", "b"]);
    const [block] = fn.blocks;
    const withInstrs = (instrs: readonly object[]) =>
      ({ ...fn, blocks: [{ ...block, instrs }] }) as unknown as IrFunction;
    const [a, b] = block!.instrs as [object, object];
    expect(
      pairedSites(
        fn,
        withInstrs([
          { ...a, alloc: 7 },
          { ...b, alloc: 8 },
        ]),
      ),
    ).toBeDefined();
    expect(
      pairedSites(
        fn,
        withInstrs([
          { ...a, alloc: 7 },
          { ...b, alloc: 7 },
        ]),
      ),
    ).toBeUndefined();
    // The second instruction is one object in both, and so has the same site: the first cannot have it as well.
    const shared = { ...b, alloc: 7 };
    expect(
      pairedSites(withInstrs([{ ...a, alloc: 5 }, shared]), withInstrs([{ ...a, alloc: 7 }, shared])),
    ).toBeUndefined();
    expect(
      pairedSites(withInstrs([{ kind: "const", value: 0 }]), withInstrs([{ kind: "const", value: -0 }])),
    ).toBeUndefined();
    expect(
      pairedSites(withInstrs([{ kind: "const", value: NaN }]), withInstrs([{ kind: "const", value: NaN }])),
    ).toBeDefined();
    expect(pairedSites(withInstrs([{ kind: "const", x: 1 }]), withInstrs([{ x: 1, kind: "const" }]))).toBeUndefined();
  });
});
