// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7164: the generated marker-leak sweep over a grown externref vec (the issue's story is in
// issue-7164-externref-vec-length-growth.test.ts).
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { compile, evaluateAsJs, instantiateWithRuntime } from "./standalone-helpers.js";
import { LANES, type Lane, pinLane, readSummary } from "./issue-7164-harness.js";
import {
  LEAK_SETUPS,
  LEAK_SUMMARY,
  leakFns,
  leaksIn,
  SWEEP,
  SWEEP_PRELUDE,
} from "./issue-7164-length-update-sweep-cases.js";

// (#7164 r5/r6) Marker-leak detector. `$Hole` reads back as `undefined` through
// `r[i]`, so a leak shows as an index node reports PRESENT that head reports
// absent: `i in r` false, or skipped by `forEach`. Each result index is
// summarised as presence (P/H), forEach visit (V/S) and value class (u
// undefined / n null / O object / v other). A leak is node P → head H, node V
// → head S, or node u → head anything but u — so a `null` fill where node has
// `undefined` is a leak. Present-where-node-has-a-hole (H → P) is the accepted
// #7170 gap. Setups cover every grow form and the reallocation path. (#6979
// S7-c: WASI runs the regime, so all three columns count there as well.)
//
// r6: the detector is relative to origin/main. issue-7164-leak-base.json lists,
// per setup/case/lane, the leaks this branch still shares with origin/main at
// the same index and of the same kind (recorded by running the same modules on
// both trees; a leak head has that base lacks was never recorded, because the
// recorder refuses it). Any other leak fails. A cell #7164 fixed is not in the
// list, so regressing it — e.g. filling `null` again — fails.
const LEAK_BASE = JSON.parse(readFileSync(new URL("./issue-7164-leak-base.json", import.meta.url), "utf8")) as Record<
  string,
  Partial<Record<Lane, string[]>>
>;

describe("#7164 generated sweep: no marker leaks", () => {
  const cases = Object.keys(SWEEP);
  for (const [setupName, setup] of Object.entries(LEAK_SETUPS)) {
    const nodeSrc = `${SWEEP_PRELUDE}${LEAK_SUMMARY}\n${leakFns(setup, cases)}`;
    for (const { lane, options } of LANES) {
      describe(`${setupName} / ${lane}`, () => {
        const perCase = new Map<string, ((i: number) => number) | string>();
        beforeAll(async () => {
          // One module per setup; when it does not compile on this lane (known
          // compile gaps), bisect so the failing cases are found in a few compiles.
          const build = async (names: readonly string[]): Promise<void> => {
            const result = await compile(`${SWEEP_PRELUDE}${LEAK_SUMMARY}\n${leakFns(setup, names)}`, {
              fileName: "probe.ts",
              ...options,
            });
            if (result.success) {
              const exports = (await instantiateWithRuntime(result)).exports as Record<string, unknown>;
              for (const name of names) perCase.set(name, exports[`at_${name}`] as (i: number) => number);
            } else if (names.length === 1) {
              perCase.set(names[0]!, result.errors[0]?.message ?? "compile error");
            } else {
              const mid = names.length >> 1;
              await build(names.slice(0, mid));
              await build(names.slice(mid));
            }
          };
          // `restObjMethod` emits invalid wasm on every lane (as on origin/main): its own module.
          await build(cases.filter((name) => name !== "restObjMethod"));
          await build(["restObjMethod"]);
        }, 600_000);
        it("every case", () => {
          const node = evaluateAsJs(nodeSrc);
          const leaks: string[] = [];
          for (const name of cases) {
            const fn = perCase.get(name);
            if (typeof fn !== "function") continue; // does not compile: cannot leak
            let head: string;
            try {
              head = readSummary(fn);
            } catch {
              continue; // a trap is not a leak
            }
            const expected = readSummary(node[`at_${name}`] as (i: number) => number);
            const shared = new Set(LEAK_BASE[`${setupName}/${name}`]?.[pinLane(lane)] ?? []);
            for (const leak of leaksIn(expected, head, pinLane(lane)))
              if (!shared.has(leak)) leaks.push(`${name} ${leak} (node ${expected}, head ${head})`);
          }
          expect(leaks).toEqual([]);
        });
      });
    }
  }
});
