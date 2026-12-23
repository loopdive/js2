// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8712 — the one compiled program of the Temporal library: every public function and getter, once with the built-ins as they
// are and once after the program replaced them. The tests of the types run in node only.
import { createContext, runInContext, runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { printedWithoutAborts, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { ANSWERS_SCRIPT, EXPECTED, namedAnswers } from "./helpers/temporal-answer-table.js";
import { linkedTemporalLibrary } from "./helpers/temporal-library.js";
import { REPLACEMENT } from "./helpers/temporal-replaced-built-ins.js";

const SLOW = 480_000;

const LIBRARY = linkedTemporalLibrary();

const PROGRAM = `${LIBRARY}
${ANSWERS_SCRIPT}
console.log(answers().join("\\n"));
${REPLACEMENT}
console.log(answers().join("\\n"));`;

/** The printed lines of {@link PROGRAM} as the answers before and after the replacement. */
function bothAnswers(lines: readonly string[]) {
  const half = Object.keys(EXPECTED).length;
  expect(lines.length).toBe(2 * half);
  return { before: namedAnswers(lines.slice(0, half)), after: namedAnswers(lines.slice(half)) };
}

/** The public functions and getters that never return in the table, in node. */
function failingMembers(): string[] {
  const realm = createContext({});
  runInContext(`${LIBRARY}\n${ANSWERS_SCRIPT}`, realm);
  const failing = new Set<string>();
  const watch = (owner: object, label: string) => {
    for (const [name, property] of Object.entries(Object.getOwnPropertyDescriptors(owner))) {
      const kind = property.get ? "get" : "value";
      const member = property[kind];
      if (typeof member !== "function" || member.prototype) continue;
      failing.add(label + name);
      const watched = function (this: unknown, ...list: unknown[]) {
        const answer = Reflect.apply(member, this, list);
        failing.delete(label + name);
        return answer;
      };
      Object.defineProperty(owner, name, { ...property, [kind]: watched });
    }
  };
  const types: Record<string, { prototype?: object }> = runInContext("Temporal", realm);
  for (const name of Object.getOwnPropertyNames(types)) {
    watch(types[name]!, `${name}.`);
    if (types[name]!.prototype) watch(types[name]!.prototype!, `${name}.prototype.`);
  }
  expect(failing.size).toBeGreaterThan(200);
  runInContext("answers()", realm);
  return [...failing];
}

describe("the table", () => {
  it("has an answer of every public function and getter, but for valueOf, which always throws", () => {
    expect(failingMembers().filter((name) => !name.endsWith(".valueOf"))).toEqual([]);
  });

  it("has the answers of node", () => {
    const lines: string[] = [];
    runInNewContext(PROGRAM, { console: { log: (text: string) => lines.push(...text.split("\n")) } });
    expect(bothAnswers(lines)).toEqual({ before: EXPECTED, after: EXPECTED });
  });
});

describe("on the standalone Prepared path", () => {
  it(
    "compiles every body and has the same answers",
    async () => {
      const lines = await printedWithoutAborts(PROGRAM, runnerOptions());
      expect(bothAnswers(lines)).toEqual({ before: EXPECTED, after: EXPECTED });
    },
    SLOW,
  );
});
