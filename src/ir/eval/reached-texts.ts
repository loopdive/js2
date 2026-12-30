// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The texts that a trial run of a file (`trial/trial-run.ts`) sees reach its calls of `eval` and of the function
 * constructors. The answer is a list of candidates, no proof that there are no others: the code that uses one compares
 * the argument with it when it runs, and any other text ends where dynamic code without a source does.
 */
import { ts } from "../../ts-api.js";
import { type FunctionKeyword, keywordOfName } from "./function-kinds.js";
import type { FunctionSite } from "./function-site-texts.js";
import type { Caller } from "./trial/built-ins.js";
import { tryOut } from "./trial/trial-run.js";
import { type BuiltIn, UNKNOWN, type Value } from "./trial/values.js";

/** More candidates than this at one site are a table of programs, which each would join the compiled one. */
export const MAX_TEXTS = 16;
/** (#9264) The tables one file may have: in characters, and in texts of `eval` that make functions and call them. */
const MAX_RUNS_OF_FILE = 640;
const MAX_CHARACTERS_OF_FILE = 200_000;
export const fitsNoFile = (runs: number, characters: number): boolean =>
  runs > MAX_RUNS_OF_FILE || characters > MAX_CHARACTERS_OF_FILE;

/** What a site was seen to run, each list of texts once, in the order of the run. */
interface ReachedTexts {
  readonly texts: readonly (readonly string[])[];
  /** The kinds of functions that its callees make; none for `eval`. */
  readonly keywords: ReadonlySet<FunctionKeyword>;
}

interface Row {
  readonly texts: Map<string, readonly string[]>;
  readonly keywords: Set<FunctionKeyword>;
  /** What gets each list of texts: `eval`, or the constructor of a keyword's functions. */
  readonly runs: Map<string, ReachedRun>;
}

export interface ReachedRun {
  /** The constructor's functions; undefined for `eval`. */
  readonly keyword?: FunctionKeyword;
  readonly texts: readonly string[];
  /** Not the site itself but what it calls, a built-in or code of another text, gives the texts to their function. */
  readonly isInner: boolean;
}

const NOTHING: Pick<Row, "texts" | "runs"> = { texts: new Map(), runs: new Map() };
const NONE: ReachedTexts = { texts: [], keywords: new Set() };
type ReachedInFile = ReadonlyMap<ts.Node, ReachedTexts & { readonly runs: readonly ReachedRun[] }>;
const byFile = new WeakMap<ts.SourceFile, ReachedInFile>();

export const reachedTexts = (site: FunctionSite): ReachedTexts => reachedInFile(site.getSourceFile()).get(site) ?? NONE;

/** Every run that was seen, by the call or `new` of `file` that it is in. */
export function reachedInFile(file: ts.SourceFile): ReachedInFile {
  let reached = byFile.get(file);
  if (!reached) byFile.set(file, (reached = reachedIn(file)));
  return reached;
}

/** Exclude speculative calls of unused functions when deciding whether to link the runtime engine. */
export const reachedInScript = (file: ts.SourceFile): ReachedInFile => reachedIn(file, false);

function reachedIn(file: ts.SourceFile, includeUncalled = true): ReachedInFile {
  const rows = new Map<ts.Node, Row>();
  tryOut(
    file,
    (site, { path }, args, caller, isInner) => {
      const keyword = keywordOfName(path);
      if (path !== "eval" && !keyword) return;
      let row = rows.get(site);
      if (!row) rows.set(site, (row = { texts: new Map(), keywords: new Set(), runs: new Map() }));
      if (keyword && !isInner) row.keywords.add(keyword);
      const texts = keyword ? convertedArguments(args, caller) : typeof args[0] === "string" ? [args[0]] : undefined;
      if (!texts) return;
      if (!isInner) row.texts.set(JSON.stringify(texts), texts);
      row.runs.set(JSON.stringify([keyword, isInner, ...texts]), { keyword, texts, isInner });
    },
    includeUncalled,
  );
  const isTable = ({ runs }: Row) => runs.size > MAX_TEXTS;
  const listed = [...rows.values()].filter(isTable).flatMap(({ runs }) => [...runs.values()]);
  const characters = listed.reduce((sum, { texts }) => sum + texts.join().length, 0);
  const running = listed.filter(({ keyword, texts }) => !keyword && texts[0]!.includes("{"));
  const isLarge = fitsNoFile(running.length, characters);
  return new Map(
    [...rows].map(([site, row]) => {
      const { texts, runs } = isLarge && isTable(row) ? NOTHING : row;
      return [site, { keywords: row.keywords, texts: [...texts.values()], runs: [...runs.values()] }] as const;
    }),
  );
}

export function convertedArguments(args: readonly Value[], caller: Caller): readonly string[] | undefined {
  const texts: string[] = [];
  for (const value of args) {
    const text = caller.text(value);
    if (text === UNKNOWN) return undefined;
    texts.push(text);
  }
  return texts;
}

const SCRIPT_SCHEME = "javascript:";
const byURLSource = new WeakMap<ts.SourceFile, readonly (readonly string[])[]>();

/**
 * A page may give the program back a script URL from its own source. The slice
 * only suggests a body. The guarded site still evaluates the method call once
 * and checks the actual string and the identity of the global constructor.
 */
export function slicedScriptBodies(site: FunctionSite): readonly (readonly string[])[] {
  const args = site.arguments;
  if ((ts.isCallExpression(site) && site.questionDotToken) || args?.length !== 1) return [];
  const call = args[0]!;
  if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) return [];
  const method = call.expression.name.text;
  const start = call.arguments[0];
  if (
    (method !== "slice" && method !== "substring") ||
    call.arguments.length !== 1 ||
    !start ||
    !ts.isNumericLiteral(start) ||
    Number(start.text) !== SCRIPT_SCHEME.length
  )
    return [];
  const file = site.getSourceFile();
  const cached = byURLSource.get(file);
  if (cached) return cached;
  const bodies = new Set<string>();
  let characters = 0;
  const visit = (node: ts.Node): boolean | undefined => {
    if (ts.isStringLiteralLike(node) && node.text.slice(0, SCRIPT_SCHEME.length).toLowerCase() === SCRIPT_SCHEME) {
      const body = node.text.slice(SCRIPT_SCHEME.length);
      if (!bodies.has(body)) characters += body.length;
      bodies.add(body);
      if (bodies.size > MAX_TEXTS || fitsNoFile(bodies.size, characters)) return true;
    }
    return ts.forEachChild(node, visit);
  };
  const texts = visit(file) ? [] : [...bodies].map((body) => [body]);
  byURLSource.set(file, texts);
  return texts;
}
