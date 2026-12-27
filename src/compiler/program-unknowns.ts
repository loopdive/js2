// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9864) Finds the unknowns of a program (`ir/text/unknowns.ts`) in its sources: the origins of values without a known
// type, what may change the methods of texts, and what may use any function.
import { Reason } from "../ir/analysis/object-flow/known.js";
import type { KnownTypes } from "../ir/analysis/object-flow/known-types.js";
import { type UnknownSource, unknownSource } from "../ir/analysis/object-flow/unknown-sources.js";
import { reportedTypes } from "../ir/analysis/object-flow/whole-program.js";
import { wholeProgram } from "../ir/classes/sealed-program.js";
import { createModuleExports } from "../ir/modules/module-export-resolution.js";
import type { IrWholeProgramPreparationInput } from "../ir/prepared-program/program-preparation.js";
import { UNKNOWN_REALM_CODE } from "../ir/program/dynamic-realm-code.js";
import { nativeStringMethod } from "../ir/program/builtin-prototype-keys.js";
import { operationKey } from "../ir/text/type-proofs.js";
import type { SlowOperation, SourceFunction } from "../ir/text/slow-spots.js";
import type { IndependentAwaits, SourcePlace, Unknown, UnknownsReport } from "../ir/text/unknowns.js";
import { isValueBridgeFile } from "../shared/contracts/value-bridge-abi.js";
import { ts } from "../ts-api.js";
import { keptByUnknowns } from "../unreached-declarations.js";
import { independentAwaits, type Wait } from "./independent-awaits.js";
import { keyOfOperation, typedOperations } from "./typed-operations.js";

/** What an unknown slows down, by the file of the slow function. */
type Costs = Map<string, { cost: number; count: number }>;

/** An unknown before it is known which files the caller wrote. */
interface FoundUnknown extends Pick<Unknown, "what" | "places" | "fix"> {
  readonly effect:
    | { readonly kind: "slows"; readonly costs: Costs; readonly reaches: readonly string[] }
    | Extract<Unknown["effect"], { kind: "keeps" }>;
}

/** The unknowns behind slow work; `isUntraced` where the flow does not take the program, mostly for its size. */
export interface UnknownsOfWork {
  readonly unknowns: readonly FoundUnknown[];
  readonly isUntraced: boolean;
}

export interface UnknownsOfSources {
  readonly unknowns: readonly FoundUnknown[];
  readonly awaits: readonly IndependentAwaits[];
}

const LONGEST_CODE = 60;
const MOST_REACHED = 3;

const onOneLine = (code: string): string => code.replace(/\s+/g, " ").trim();
const shortened = (code: string): string => (code.length > LONGEST_CODE ? `${code.slice(0, LONGEST_CODE - 1)}…` : code);
const codeOf = (node: ts.Node): string => shortened(onOneLine(node.getText()));

/** `place`, located in `text`, which the author wrote: with its line there where the compiler has rewritten the code. */
export function asWritten(place: SourcePlace, text: string): SourcePlace {
  if (onOneLine(text).includes(place.code.replace(/…$/, ""))) return place;
  return { ...place, code: shortened(onOneLine(text.split(/\r?\n/)[place.line - 1] ?? "")) };
}

/** `node` as a reader is shown it: a name with what is done with it, a parameter with its function. */
function placeOf(node: ts.Node): SourcePlace {
  const source = node.getSourceFile();
  const isPart = ts.isParameter(node) || (ts.isIdentifier(node) && !ts.isSourceFile(node.parent.parent));
  const shown = isPart ? node.parent : node;
  const { line, character } = source.getLineAndCharacterOfPosition(node.getStart());
  return { file: source.fileName, line: line + 1, column: character + 1, code: codeOf(shown) };
}

function addCost(costs: Costs, file: string, cost: number): void {
  const before = costs.get(file) ?? { cost: 0, count: 0 };
  costs.set(file, { cost: before.cost + cost, count: before.count + 1 });
}

/** The operations of the functions, each with the file of its function. */
const slowOperations = (functions: readonly SourceFunction[]): { file: string; operation: SlowOperation }[] =>
  functions.flatMap(({ file, spots }) =>
    spots.flatMap(({ operations }) => operations.map((operation) => ({ file, operation }))),
  );

const CALLERS = "code outside the program can pass or store anything here";
/** Measured (#9864): 3 to 37 times as fast for loops over such numbers. A text gains nothing by `String(…)`. */
const COPY = "copy the numbers you need of it with Number(…) into variables, an object literal or a new array";

interface Words {
  readonly what: string;
  readonly fix?: string;
}

/** The reasons of the flow  in the words of an author. */
const WORDS: ReadonlyMap<string, Words> = new Map(
  Object.entries({
    [Reason.json]: {
      what: "a JSON text can hold anything",
      fix: COPY,
    },
    [Reason.unseenCaller]: { what: "nothing in the program shows who calls this function, and with what" },
    [Reason.unspelledKey]: {
      what: "a key that is made at run time can also name a built-in property",
      fix: "use a Map",
    },
    [Reason.codeOfText]: { what: "code that is made of a text can answer anything" },
    [Reason.writtenGlobal]: { what: "what this built-in answers can be anything" },
    [Reason.awaited]: { what: "what this waits for can be anything" },
    [Reason.caught]: { what: "a caught error can be any value" },
    [Reason.caughtProperty]: { what: "a caught error can be any value" },
    [Reason.made]: { what: "the class of this object is not known" },
    [Reason.name]: { what: "what this name holds is not known" },
    [Reason.answer]: { what: "what this call answers can be anything" },
  } satisfies Record<string, Words>),
);

/** Built-ins of which more is known than that they can answer anything. */
const ANSWERS: ReadonlyMap<string, string> = new Map([
  ["JSON.parse", Reason.json],
  [UNKNOWN_REALM_CODE, Reason.codeOfText],
]);

/** How the unknown value gets into the code of the author: a parameter with its function, or what else has a name. */
function wayIn(met: ts.Expression, known: KnownTypes): { readonly name: string; readonly at: ts.Node } | undefined {
  if (ts.isPropertyAccessExpression(met)) return { name: `the property \`${met.name.text}\``, at: met };
  if (!ts.isIdentifier(met)) return undefined;
  const declaration = known.declarationOf(met);
  if (!declaration || !ts.isParameter(declaration)) return { name: `\`${met.text}\``, at: met };
  const owner = ts.getNameOfDeclaration(declaration.parent);
  return { name: `the parameter \`${met.text}\`${owner ? ` of \`${codeOf(owner)}\`` : ""}`, at: declaration };
}

interface Origin extends Words {
  readonly at: ts.Node;
  /** All that comes in the same way is one unknown, shown where it costs the most. Others have a place each. */
  readonly key: ts.Node | string;
}

function originOf({ at, reason }: UnknownSource, met: ts.Expression): Origin {
  if (isValueBridgeFile(at.getSourceFile().fileName))
    return {
      key: CALLERS,
      at: met,
      what: CALLERS,
      fix: COPY,
    };
  // The flow has no place for what a built-in object holds.
  const place = ts.isSourceFile(at) ? met : at;
  const builtIn = ts.isCallExpression(place) ? ANSWERS.get(place.expression.getText()) : undefined;
  const words =
    reason === Reason.awaited && ts.isFunctionLike(place)
      ? { what: "the answer of this async function is not known" }
      : (WORDS.get(builtIn ?? reason) ?? { what: "what this holds is not known" });
  return { key: reason === Reason.unseenCaller ? reason : place, at: place, ...words };
}

function flowOf(input: IrWholeProgramPreparationInput): KnownTypes | undefined {
  const { checker, sourceFiles, inventoryOptions } = input;
  const program = wholeProgram(sourceFiles, input);
  const exports = createModuleExports(checker, sourceFiles, inventoryOptions?.resolvedDependencies);
  return program && reportedTypes(program, checker, exports);
}

/** An operation that calls the value or a method of it, other than one that lists have: it is no number and no list. */
function isCallOfValue(node: ts.Node): boolean {
  const call = ts.isCallExpression(node.parent) && node.parent.expression === node ? node.parent : node;
  if (!ts.isCallExpression(call)) return false;
  const { expression: callee } = call;
  return !(ts.isPropertyAccessExpression(callee) && callee.name.text in Array.prototype);
}

/** A way by which the unknown value reaches slow code. */
interface Way {
  readonly at: ts.Node;
  readonly cost: number;
  readonly isCalled: boolean;
}

function unknownTypes(
  functions: readonly SourceFunction[],
  input: IrWholeProgramPreparationInput,
  known: KnownTypes,
): FoundUnknown[] {
  const operations = new Map(
    input.sourceFiles.flatMap((source) =>
      typedOperations(source).map(
        (operation) => [`${source.fileName}:${keyOfOperation(source, operation.node)}`, operation] as const,
      ),
    ),
  );
  interface Row extends Origin {
    readonly costs: Costs;
    readonly ways: Map<string, Way>;
  }
  const rows = new Map<Origin["key"], Row>();
  for (const { file, operation } of slowOperations(functions)) {
    const asked = operations.get(`${operation.site.file}:${operationKey(operation.site)}`);
    const source = asked?.operands.map((each) => unknownSource(each, known)).find((each) => each !== undefined);
    const met = source && [...source.path].reverse().find((each) => !isValueBridgeFile(each.getSourceFile().fileName));
    if (!asked || !source || !met) continue;
    const origin = originOf(source, met);
    const row = rows.get(origin.key) ?? { ...origin, costs: new Map(), ways: new Map() };
    rows.set(origin.key, row);
    addCost(row.costs, file, operation.cost);
    const way = wayIn(met, known);
    if (!way) continue;
    const { cost = 0, isCalled = false } = row.ways.get(way.name) ?? {};
    const isCall = isCalled || isCallOfValue(asked.node);
    row.ways.set(way.name, { at: way.at, cost: cost + operation.cost, isCalled: isCall });
  }
  return [...rows.values()].map(({ what, fix, costs, ways, at, key }) => {
    const reached = [...ways].sort(([, a], [, b]) => b.cost - a.cost);
    const main = reached[0]?.[1];
    const place = typeof key === "string" ? (main?.at ?? at) : at;
    // A copy helps where the program reads numbers of a parameter.
    const canCopy = key !== CALLERS || (ts.isParameter(place) && !main?.isCalled);
    const reaches = reached.slice(0, MOST_REACHED).map(([name]) => name);
    return {
      what,
      fix: canCopy ? fix : undefined,
      places: [placeOf(place)],
      effect: { kind: "slows", costs, reaches },
    };
  });
}

/** `routes`: the places that may change the methods of a text (`pristine-prototypes.ts`). */
function unknownStringMethods(functions: readonly SourceFunction[], routes: readonly ts.Node[]): FoundUnknown[] {
  const costs: Costs = new Map();
  for (const { file, operation } of slowOperations(functions))
    if (nativeStringMethod(operation.property) !== undefined) addCost(costs, file, operation.cost);
  if (routes.length === 0 || costs.size === 0) return [];
  return [
    {
      what: "this could change the methods of texts, so each call of one looks it up again",
      places: [...new Set(routes)].map(placeOf),
      effect: { kind: "slows", costs, reaches: [] },
      fix: "spell the property out, use a Map for keys that are made at run time, and hand no built-in class or prototype on",
    },
  ];
}

/** The unknowns behind the slow places of `functions`, which are read off the final IR of the same program. */
export function unknownsOfWork(
  functions: readonly SourceFunction[],
  input: IrWholeProgramPreparationInput,
  stringRoutes: readonly ts.Node[],
): UnknownsOfWork {
  const known = flowOf(input);
  const types = known ? unknownTypes(functions, input, known) : [];
  return { unknowns: [...types, ...unknownStringMethods(functions, stringRoutes)], isUntraced: !known };
}

/** What the whole sources show, before unused functions are left out of them. */
export function unknownsOfSources(
  sources: readonly ts.SourceFile[],
  entry: ts.SourceFile,
  anyExport: boolean,
): UnknownsOfSources {
  const { places, functions } = keptByUnknowns(sources, entry, anyExport);
  const lengthOf = (nodes: readonly ts.Node[]): number =>
    nodes.reduce((sum, node) => sum + node.end - node.getStart(), 0);
  const kept: FoundUnknown = {
    what: "this can use any function by its name, so none can be left out",
    places: places.map(placeOf),
    effect: { kind: "keeps", share: lengthOf(functions) / lengthOf(sources), count: functions.length },
    fix: "import the functions by their names, and write code that is known in advance as code instead of as a text",
  };
  return {
    unknowns: functions.length > 0 ? [kept] : [],
    awaits: sources.flatMap(independentAwaits).map(awaitsReport),
  };
}

function awaitsReport(waits: readonly Wait[]): IndependentAwaits {
  const places = waits.map(({ statement }) => placeOf(statement));
  return { place: places[0]!, lines: places.map(({ line }) => line), together: togetherOf(waits) };
}

/** Undefined where it takes more than a line. */
function togetherOf(waits: readonly Wait[]): string | undefined {
  const keyword = waits.every(({ statement }) => statement.declarationList.flags & ts.NodeFlags.Const)
    ? "const"
    : "let";
  const names = waits.map(({ name }) => name.getText()).join(", ");
  const operands = waits.map(({ operand }) => operand.getText()).join(", ");
  const code = `${keyword} [${names}] = await Promise.all([${operands}]);`;
  return code.includes("\n") ? undefined : code;
}

/** `written` gives a place in what the caller wrote, or undefined; `whole` is the cost of all slow places there. */
export function unknownsReport(
  work: UnknownsOfWork,
  { unknowns: ofSources, awaits }: UnknownsOfSources,
  written: (place: SourcePlace) => SourcePlace | undefined,
  whole: number,
): UnknownsReport {
  const isWritten = (file: string): boolean => written({ file, line: 1, column: 1, code: "" }) !== undefined;
  const effectOf = ({ effect }: FoundUnknown): Unknown["effect"] => {
    if (effect.kind === "keeps") return effect;
    const costs = [...effect.costs].filter(([file]) => isWritten(file)).map(([, each]) => each);
    const sum = (key: "cost" | "count"): number => costs.reduce((total, each) => total + each[key], 0);
    return { kind: "slows", share: whole > 0 ? sum("cost") / whole : 0, count: sum("count"), reaches: effect.reaches };
  };
  const rows = [...ofSources, ...work.unknowns].flatMap((found): Unknown[] => {
    const places = found.places.map(written);
    // The author can not take away a place that the compiler added.
    if (!places.every((place) => place !== undefined)) return [];
    return [{ what: found.what, places, effect: effectOf(found), fix: found.fix }];
  });
  return {
    unknowns: rows.filter(({ effect }) => effect.count > 0).sort((a, b) => b.effect.share - a.effect.share),
    isUntraced: work.isUntraced,
    awaits: awaits.flatMap((each) => {
      const lines = each.lines.map((line) => written({ ...each.place, line })?.line);
      const place = written(each.place);
      return place && lines.every((line) => line !== undefined) ? [{ ...each, place, lines }] : [];
    }),
  };
}
