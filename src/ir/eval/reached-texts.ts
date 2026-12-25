// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The texts that a trial run of a file (`trial/trial-run.ts`) sees reach its calls of `eval` and of the function
 * constructors. The answer is a list of candidates, no proof that there are no others: the code that uses one compares
 * the argument with it when it runs, and any other text ends where dynamic code without a source does.
 */
import type { ts } from "../../ts-api.js";
import { CONSTRUCTOR_NAMES, type FunctionKeyword } from "./function-kinds.js";
import type { FunctionSite } from "./function-site-texts.js";
import type { Caller } from "./trial/built-ins.js";
import { tryOut } from "./trial/trial-run.js";
import { type BuiltIn, UNKNOWN, type Value } from "./trial/values.js";

/** More candidates than this at one site are a table of programs, which each would join the compiled one. */
const MAX_TEXTS = 16;
/** (#9264) The tables one file may have, in texts and in their characters. */
const MAX_TEXTS_OF_FILE = 640;
const MAX_CHARACTERS_OF_FILE = 24_000;

/** What a site was seen to run, each list of texts once, in the order of the run. */
interface ReachedTexts {
  readonly texts: readonly (readonly string[])[];
  /** The kinds of functions that its callees make; none for `eval`. */
  readonly keywords: ReadonlySet<FunctionKeyword>;
}

interface Row {
  readonly texts: Map<string, readonly string[]>;
  readonly keywords: Set<FunctionKeyword>;
}

const KEYWORDS = new Map(
  Object.entries(CONSTRUCTOR_NAMES).map(([keyword, name]) => [name, keyword as FunctionKeyword]),
);
const NONE: ReachedTexts = { texts: [], keywords: new Set() };
const byFile = new WeakMap<ts.SourceFile, ReadonlyMap<ts.Node, ReachedTexts>>();

export function reachedTexts(site: FunctionSite): ReachedTexts {
  const file = site.getSourceFile();
  let reached = byFile.get(file);
  if (!reached) byFile.set(file, (reached = reachedIn(file)));
  return reached.get(site) ?? NONE;
}

function reachedIn(file: ts.SourceFile): ReadonlyMap<ts.Node, ReachedTexts> {
  const rows = new Map<ts.Node, Row>();
  tryOut(file, (site, { path }, args, caller) => {
    const keyword = KEYWORDS.get(path);
    if (path !== "eval" && !keyword) return;
    let row = rows.get(site);
    if (!row) rows.set(site, (row = { texts: new Map(), keywords: new Set() }));
    if (keyword) row.keywords.add(keyword);
    const texts = keyword ? convertedArguments(args, caller) : typeof args[0] === "string" ? [args[0]] : undefined;
    if (texts) row.texts.set(JSON.stringify(texts), texts);
  });
  const isTable = ({ texts }: Row) => texts.size > MAX_TEXTS;
  const listed = [...rows.values()].filter(isTable).flatMap(({ texts }) => [...texts.keys()]);
  const isLarge = listed.length > MAX_TEXTS_OF_FILE || listed.join("").length > MAX_CHARACTERS_OF_FILE;
  return new Map(
    [...rows].map(
      ([site, row]) => [site, { ...row, texts: isLarge && isTable(row) ? [] : [...row.texts.values()] }] as const,
    ),
  );
}

function convertedArguments(args: readonly Value[], caller: Caller): readonly string[] | undefined {
  const texts: string[] = [];
  for (const value of args) {
    const text = caller.text(value);
    if (text === UNKNOWN) return undefined;
    texts.push(text);
  }
  return texts;
}
