// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8712 — the one compiled program of the Temporal library: every public function and getter, once with the built-ins as they
// are and once after the program replaced them. The tests of the types run in node only.
import { createContext, runInContext, runInNewContext } from "node:vm";
import { beforeAll, describe, expect, it } from "vitest";
import { requireCurrentBundle, runBundled } from "./helpers/bundled-compiler.js";
import { ANSWERS_SCRIPT, SUBJECTS } from "./helpers/temporal-answer-table.js";
import { linkedTemporalLibrary } from "./helpers/temporal-library.js";
import { REPLACEMENT } from "./helpers/temporal-replaced-built-ins.js";

const SLOW = 480_000;

const LIBRARY = linkedTemporalLibrary();

/** Each answer under the text of its call. */
const EXPECTED = Object.fromEntries(
  SUBJECTS.flatMap(({ name, getters = {}, calls = [] }) => [
    ...Object.entries(getters).map(([getter, value]) => [`${name}.${getter}`, String(value)]),
    ...calls.map(([method, argumentsList, value]) => [`${name}.${method}(${argumentsList})`, value]),
  ]),
);

const PROGRAM = `${LIBRARY}
${ANSWERS_SCRIPT}
console.log(answers().join("\\n"));
${REPLACEMENT}
console.log(answers().join("\\n"));`;

/** The printed lines of {@link PROGRAM} as the answers before and after the replacement. */
function bothAnswers(lines: readonly string[]) {
  const names = Object.keys(EXPECTED);
  expect(lines.length).toBe(2 * names.length);
  const named = (from: number) => Object.fromEntries(names.map((name, index) => [name, lines[from + index]]));
  return { before: named(0), after: named(names.length) };
}

/** The public functions and getters that the table does not use, in node. */
function unusedMembers(): string[] {
  const realm = createContext({});
  runInContext(`${LIBRARY}\n${ANSWERS_SCRIPT}`, realm);
  const unused = new Set<string>();
  const watch = (owner: object, label: string) => {
    for (const [name, property] of Object.entries(Object.getOwnPropertyDescriptors(owner))) {
      const kind = property.get ? "get" : "value";
      const member = property[kind];
      if (typeof member !== "function" || member.prototype) continue;
      unused.add(label + name);
      const watched = function (this: unknown, ...list: unknown[]) {
        unused.delete(label + name);
        return Reflect.apply(member, this, list);
      };
      Object.defineProperty(owner, name, { ...property, [kind]: watched });
    }
  };
  const types: Record<string, { prototype?: object }> = runInContext("Temporal", realm);
  for (const name of Object.getOwnPropertyNames(types)) {
    watch(types[name]!, `${name}.`);
    if (types[name]!.prototype) watch(types[name]!.prototype!, `${name}.prototype.`);
  }
  expect(unused.size).toBeGreaterThan(200);
  runInContext("answers()", realm);
  return [...unused];
}

describe("the table", () => {
  it("uses every public function and getter", () => {
    expect(unusedMembers()).toEqual([]);
  });

  it("has the answers of node", () => {
    const lines: string[] = [];
    runInNewContext(PROGRAM, { console: { log: (text: string) => lines.push(...text.split("\n")) } });
    expect(bothAnswers(lines)).toEqual({ before: EXPECTED, after: EXPECTED });
  });
});

describe("on the standalone Prepared path", () => {
  beforeAll(requireCurrentBundle, 60_000);

  it(
    "compiles every body and has the same answers",
    async ({ signal }) => {
      const { errors, abortBodies, lines } = await runBundled(PROGRAM, signal);
      expect({ errors, abortBodies }).toEqual({ errors: [], abortBodies: [] });
      expect(bothAnswers(lines)).toEqual({ before: EXPECTED, after: EXPECTED });
    },
    SLOW,
  );
});
