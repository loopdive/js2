// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { setImmediate } from "node:timers/promises";
import { expect, it } from "vitest";
import type { CompileOptions } from "../../src/index.js";
import { allAnswersOfProject, allAnswersWith } from "./both-answers.js";

/** A title and the source of a function body or of a program. */
export type Row = readonly [title: string, source: string];

/** The rows of programs whose `run()` is the answer. */
export const runRows = (programs: Readonly<Record<string, string>>): Row[] =>
  Object.entries(programs).map(([title, program]) => [title, `${program}\nreturn run();`]);

/** The programs whose `run()` is the answer, for {@link programsAgreeWithNode}. */
export const runPrograms = (programs: Readonly<Record<string, string>>): Row[] =>
  Object.entries(programs).map(([title, program]) => [title, `${program}\nexport const test = (): unknown => run();`]);

interface Answers {
  readonly js2: Readonly<Record<string, unknown>>;
  readonly node: Readonly<Record<string, unknown>>;
}

/** One test for each title: `row<i>` answers in js2 what it answers in Node. */
function eachAgrees(titles: readonly string[], ask: () => Promise<Answers>, isGap?: (title: string) => boolean): void {
  let asked: Promise<Answers> | undefined;
  // The compiler never waits, and a worker that never does either cannot report to vitest. The first
  // test asks, not a hook: the times of a file (scripts/equivalence-times.json) count its tests only.
  const answers = (): Promise<Answers> => (asked ??= setImmediate().then(ask));
  for (const [i, title] of titles.entries()) {
    const test = isGap?.(title) ? it.fails : it;
    test(
      title,
      async () => {
        const { js2, node } = await answers();
        expect(js2[`row${i}`]).toEqual(node[`row${i}`]);
      },
      600_000,
    );
  }
}

interface Options {
  /** The rows that show a known gap. */
  readonly isGap?: (title: string) => boolean;
  readonly compile?: CompileOptions;
}

/** One test for each row: its function answers in js2 what it answers in Node. All of them are one module, for speed. */
export function rowsAgreeWithNode(
  rows: readonly Row[],
  { prelude = "", isGap, compile }: Options & { /** What every row may use. */ readonly prelude?: string } = {},
): void {
  const functions = rows.map(([, body], i) => `export function row${i}(): any {\n${body}\n}`);
  eachAgrees(
    rows.map(([title]) => title),
    () => allAnswersWith(compile, [prelude, ...functions].join("\n")),
    isGap,
  );
}

/** More in one project would keep the worker from reporting for too long. */
const PROGRAMS_IN_A_PROJECT = 40;

/**
 * One test for each program: its export `test` answers in js2 what it answers
 * in Node. Each stays a module of its own, with its own top level; a project
 * holds many of them, for speed.
 */
export function programsAgreeWithNode(
  programs: readonly Row[],
  { extension = "ts", isGap, compile }: Options & { readonly extension?: "ts" | "js" } = {},
): void {
  for (let start = 0; start < programs.length; start += PROGRAMS_IN_A_PROJECT) {
    const some = programs.slice(start, start + PROGRAMS_IN_A_PROJECT);
    const files = Object.fromEntries(some.map(([, source], i) => [`./program${i}.${extension}`, source]));
    const calls = some.map(
      (_, i) =>
        `import { test as test${i} } from "./program${i}.${extension}";\nexport const row${i} = (): any => test${i}();`,
    );
    eachAgrees(
      some.map(([title]) => title),
      () => allAnswersOfProject(calls.join("\n"), files, compile),
      isGap,
    );
  }
}
