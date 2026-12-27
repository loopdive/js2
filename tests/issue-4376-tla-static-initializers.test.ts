// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #4376: static fields and blocks of classes in modules that await.
import { expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";
import { answersOfTwoFiles } from "./helpers/two-files.js";

it.each([
  [
    "keeps static fields and blocks on their source-order sides of a top-level await",
    `
          let phase = 0;
          class Before {
            static x = (phase = 1, 40);
            static {
              Before.x = Before.x + 2;
              phase = Before.x;
            }
          }
          const before = Before.x * 100 + phase;
          await Promise.resolve(undefined);
          phase = phase + 1;
          class After {
            static y = (phase = phase + 1, 7);
            static { phase = phase + After.y; }
          }
          export function probe(): number { return before * 100000 + Before.x * 1000 + After.y * 100 + phase; }
        `,
    424242751,
  ],
  [
    "does not lift a branch-local class static block out of its false branch",
    `
          let phase = 0;
          if (false) {
            class Skipped {
              static value = (phase = 1, 40);
              static { phase = phase + Skipped.value; }
            }
          }
          await Promise.resolve(undefined);
          export function probe(): number { return phase; }
        `,
    0,
  ],
  [
    "evaluates a branch-local class static block when its true branch runs",
    `
          let phase = 0;
          if (true) {
            class Runs {
              static value = (phase = 1, 40);
              static { phase = phase + Runs.value; }
            }
          }
          await Promise.resolve(undefined);
          export function probe(): number { return phase; }
        `,
    41,
  ],
  [
    "keeps a nested class static throw inside its enclosing catch",
    `
          let phase = 0;
          try {
            class Throws {
              static { throw 1; }
            }
          } catch {
            phase = 2;
          }
          await Promise.resolve(undefined);
          export function probe(): number { return phase; }
        `,
    2,
  ],
])("%s", async (_, source, answer) => {
  expect((await js2Exports(source)).probe!()).toBe(answer);
});

it("does not evaluate the statics of an importing module before its dependency is ready", async () => {
  const dependency = "export let state = 1; await Promise.resolve(); state = 2;";
  const entry = "let observed = 0; class Entry { static value = state; static { observed = Entry.value; } }";
  expect(await answersOfTwoFiles(dependency, "state", entry, ["Entry.value * 10 + observed"])).toEqual(["22"]);
});
