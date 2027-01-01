// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Runs the program of a compile in Node, with a probe at each value that an answer of the analysis makes a
// claim of (`claims.mts`), and reports the claims that a value of the run breaks.
import { typedOperations } from "../../../src/compiler/typed-operations.ts";
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import { ts } from "../../../src/ts-api.ts";
import { wrappedSource } from "../wrapped-source.mts";
import type { Answers } from "./answers.mts";
import { birthsOf } from "./births.mts";
import { claimsOf } from "./claims.mts";
import { ownFiles, placeOf, shortText } from "./places.mts";
import { type Realm, UNSEEN, type Watch, type Wrong } from "./probes.mts";
import { questionsOf } from "./questions.mts";
import { runRealm } from "./run-realm.mts";
import { type RunSource, runSourceOf } from "./run-source.mts";
import { watching, wrapsOf } from "./run-watch.mts";

export interface RunOptions {
  /** What runs after the program, as calls of its exports do. */
  readonly drive: string;
  /** How many values of one probe are checked: all of them where this is left out, which a long loop makes slow. */
  readonly most?: number;
  /** How long the program may run with its probes. */
  readonly seconds?: number;
}

export interface RunCheck {
  /** The places with a claim of the answers, and those of them where a value of the run could have broken one. */
  readonly places: number;
  readonly placesChecked: number;
  /** The claims that the run has no value to hold against: nothing of the run could have broken them. */
  readonly unseen: number;
  /** The values that a claim speaks of, and how many of them the run got to. */
  readonly probes: number;
  readonly reached: number;
  /** Of those, the ones where a value could have broken the claim. The others show nothing of it. */
  readonly checked: number;
  /** How many objects were taken for those of a layout by their fields alone: the run did not see them made. */
  readonly byFieldsAlone: number;
  /** How many values came to a probe that had looked at its most (`RunOptions.most`): they were not looked at. */
  readonly skipped: number;
  /** One line for each place where the run breaks a claim, with how often. */
  readonly wrong: readonly string[];
  /** Where the check itself threw: a failure of this tool, not of the program or of the analysis. */
  readonly errors: readonly string[];
  /** What the program did in place of ending by itself, or why it was not run. */
  readonly thrown?: string;
  /** Whether the run was ended at its time limit, so that only a part of it was looked at. */
  readonly stopped: boolean;
}

const SECONDS = 300;

const notRun = (why: string): RunCheck => ({
  places: 0,
  placesChecked: 0,
  unseen: 0,
  probes: 0,
  reached: 0,
  checked: 0,
  byFieldsAlone: 0,
  skipped: 0,
  wrong: [],
  errors: [],
  thrown: `not run: ${why}`,
  stopped: false,
});

/** The text that runs: the file's with the calls of the watches in it, and what drives the program after it. */
function codeOf(source: RunSource, watches: readonly Watch[], drive: string, isStrict: boolean): string {
  const body = `${wrappedSource(source.text, watches.flatMap(wrapsOf))}\n;${drive}`;
  // The names at the top of a module are its own, and those of a script are the global object's.
  return source.isModule ? `(function(){${isStrict ? '"use strict";' : ""}${body}\n})()` : body;
}

export function checkAnswers(known: KnownTypes, answers: Answers, options: RunOptions): RunCheck {
  const { drive, most = Infinity, seconds = SECONDS } = options;
  const [file, ...others] = ownFiles(known.sources);
  if (!file || others.length > 0) return notRun(`the program has ${others.length + (file ? 1 : 0)} files of its own`);
  const source = runSourceOf(file);
  if (typeof source === "string") return notRun(source);
  const { global, run, ...engine } = runRealm();
  const realm: Realm = { ...source, ...engine };
  const operations = typedOperations(file);
  const births = birthsOf(known, realm, operations.map(({ node }) => node).filter(ts.isNewExpression));
  const claims = claimsOf(known, answers, births, realm);
  const claimed = operations.flatMap(({ node, operands }) => {
    const place = placeOf(node, file);
    return questionsOf(known, node, operands)
      .flatMap(claims.of)
      .map((held) => ({ held, place }));
  });
  const unseen = claimed.filter(({ held }) => held === UNSEEN);
  const asked = claimed.flatMap(({ held, place }) => (held === UNSEEN ? [] : held.map((probe) => ({ probe, place }))));
  // Of two calls around one expression the later is inside, and gets its value first: a claim looks at a value that
  // is noted as made, and the claims note what the births have told.
  const watches: readonly Watch[] = [...asked.map(({ probe }) => probe), ...claims.recorders, ...births.recorders];
  const wrong = new Map<string, number>();
  const errors = new Set<string>();
  const lineOf = ({ at, what }: Wrong): string => `${placeOf(realm.original(at) ?? at, file)}: ${what}`;
  const count = (line: string): void => void wrong.set(line, (wrong.get(line) ?? 0) + 1);
  const { hooks, seen, skipped, decided } = watching(watches, most, {
    wrong: ({ at, about = at }, said) => count(lineOf({ at, what: `${shortText(realm.textOf(about))} ${said}` })),
    threw: ({ at }, error) => void errors.add(lineOf({ at, what: `the check threw ${String(error)}` })),
  });
  for (const [name, value] of Object.entries(hooks)) Object.defineProperty(global, name, { value });

  const { thrown, stopped } = run(codeOf(source, watches, drive, known.flow.isStrict(file)), file.fileName, seconds);
  let byFieldsAlone = 0;
  try {
    for (const each of [...births.wrong(), ...claims.wrongAtEnd()]) count(lineOf(each));
    byFieldsAlone = claims.byFieldsAlone();
  } catch (error) {
    errors.add(`after the run: the check threw ${String(error)}`);
  }
  const placesOf = (claims: readonly { readonly place: string }[]): number =>
    new Set(claims.map(({ place }) => place)).size;
  // The probes are the first of the watches.
  const telling = asked.filter((_, at) => decided.has(at));
  return {
    places: placesOf(claimed),
    placesChecked: placesOf(telling),
    unseen: unseen.length,
    probes: asked.length,
    reached: asked.filter((_, at) => seen[at]! > 0).length,
    checked: telling.length,
    byFieldsAlone,
    skipped: asked.reduce((sum, _, at) => sum + skipped[at]!, 0),
    wrong: [...wrong].map(([line, times]) => `${line} (${times} times)`),
    errors: [...errors],
    thrown: thrown && `the program ${thrown}`,
    stopped,
  };
}
