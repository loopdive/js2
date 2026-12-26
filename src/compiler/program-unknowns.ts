// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9864) Finds the unknowns of a program (`ir/text/unknowns.ts`) in its sources: the origins of values without a known
// type, what may change the methods of texts, and what may use any function.
import { WRITTEN_GLOBAL } from "../ir/analysis/object-flow/known.js";
import { type KnownTypes, knownTypesInTime } from "../ir/analysis/object-flow/known-types.js";
import { type UnknownSource, unknownSource } from "../ir/analysis/object-flow/unknown-sources.js";
import { analyzedProgram } from "../ir/classes/sealed-program.js";
import { createModuleExports } from "../ir/modules/module-export-resolution.js";
import type { IrWholeProgramPreparationInput } from "../ir/prepared-program/program-preparation.js";
import { nativeStringMethod } from "../ir/program/builtin-prototype-keys.js";
import { operationKey } from "../ir/text/type-proofs.js";
import type { SlowOperation, SourceFunction } from "../ir/text/slow-spots.js";
import type { IndependentAwaits, SourcePlace, Unknown, UnknownsReport } from "../ir/text/unknowns.js";
import { skipOuterExpressions } from "../shared/binding-writes.js";
import { isValueBridgeFile } from "../shared/contracts/value-bridge-abi.js";
import { ts } from "../ts-api.js";
import { keptByUnknowns } from "../unreached-declarations.js";
import { independentAwaits } from "./independent-awaits.js";
import { typedOperations } from "./typed-operations.js";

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

function codeOf(node: ts.Node): string {
  const code = node.getText().replace(/\s+/g, " ");
  return code.length > LONGEST_CODE ? `${code.slice(0, LONGEST_CODE - 1)}…` : code;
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
/** The flow's reason for a parameter of a function that something it does not follow may call. */
const UNSEEN_CALLS = "value from outside the file";
const JSON_TEXT = "what a JSON text holds";

interface Words {
  readonly what: string;
  readonly fix?: string;
}

/** The reasons of the flow (`open(…)` in `object-flow`) in the words of an author. */
const WORDS: ReadonlyMap<string, Words> = new Map(
  Object.entries({
    [JSON_TEXT]: {
      what: "a JSON text can hold anything",
      fix: COPY,
    },
    [UNSEEN_CALLS]: { what: "nothing in the program shows who calls this function, and with what" },
    "built-in property under a key that is not spelled": {
      what: "a key that is made at run time can also name a built-in property",
      fix: "use a Map",
    },
    "what a text gives as code": { what: "code that is made of a text can answer anything" },
    [WRITTEN_GLOBAL]: { what: "what this built-in answers can be anything" },
    "awaited value": { what: "what this waits for can be anything" },
    "error from outside the file": { what: "a caught error can be any value" },
    "property of an error that the engine throws": { what: "a caught error can be any value" },
    "object that a function outside the file makes": { what: "the class of this object is not known" },
    "global or imported name": { what: "what this name holds is not known" },
    "result of a function that the file does not create": { what: "what this call answers can be anything" },
  } satisfies Record<string, Words>),
);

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
  const isParse = ts.isCallExpression(place) && place.expression.getText() === "JSON.parse";
  const words = WORDS.get(isParse ? JSON_TEXT : reason) ?? { what: `the value is not known here: ${reason}` };
  return { key: reason === UNSEEN_CALLS ? reason : place, at: place, ...words };
}

function flowOf(sources: readonly ts.SourceFile[], input: IrWholeProgramPreparationInput): KnownTypes | undefined {
  const exports = createModuleExports(input.checker, sources, input.inventoryOptions?.resolvedDependencies);
  const program = analyzedProgram(sources, input, exports);
  return program && knownTypesInTime(program.entry, input.checker, program.assumptions);
}

function unknownTypes(
  functions: readonly SourceFunction[],
  input: IrWholeProgramPreparationInput,
  known: KnownTypes,
): FoundUnknown[] {
  const operands = new Map(
    input.sourceFiles.flatMap((source) =>
      typedOperations(source).map(({ node, operands }) => [placeKey(source, node), operands] as const),
    ),
  );
  interface Row extends Origin {
    readonly costs: Costs;
    /** The cost by the ways in. */
    readonly ways: Map<string, { cost: number; at: ts.Node }>;
  }
  const rows = new Map<Origin["key"], Row>();
  for (const { file, operation } of slowOperations(functions)) {
    const asked = operands.get(`${operation.site.file}:${operationKey(operation.site)}`) ?? [];
    const source = asked.map((each) => unknownSource(each, known)).find((each) => each !== undefined);
    const met = source && [...source.path].reverse().find((each) => !isValueBridgeFile(each.getSourceFile().fileName));
    if (!source || !met) continue;
    const origin = originOf(source, met);
    const row = rows.get(origin.key) ?? { ...origin, costs: new Map(), ways: new Map() };
    rows.set(origin.key, row);
    addCost(row.costs, file, operation.cost);
    const way = wayIn(met, known);
    if (way) row.ways.set(way.name, { at: way.at, cost: (row.ways.get(way.name)?.cost ?? 0) + operation.cost });
  }
  return [...rows.values()].map(({ what, fix, costs, ways, at, key }) => {
    const reached = [...ways].sort(([, a], [, b]) => b.cost - a.cost);
    const place = typeof key === "string" ? (reached[0]?.[1].at ?? at) : at;
    const reaches = reached.slice(0, MOST_REACHED).map(([name]) => name);
    // What callers do to an object of the program has no such remedy.
    const remedy = key === CALLERS && !ts.isParameter(place) ? undefined : fix;
    return { what, fix: remedy, places: [placeOf(place)], effect: { kind: "slows", costs, reaches } };
  });
}

function placeKey(source: ts.SourceFile, node: ts.Node): string {
  const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
  return `${source.fileName}:${operationKey({ line: line + 1, column: character, end: node.end })}`;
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
  const known = flowOf(input.sourceFiles, input);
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
    what: "this could use any function by its name, so none can be left out",
    places: places.map(placeOf),
    effect: { kind: "keeps", share: lengthOf(functions) / lengthOf(sources), count: functions.length },
    fix: "import the functions by their names, and write code that is known in advance as code instead of as a text",
  };
  return {
    unknowns: functions.length > 0 ? [kept] : [],
    awaits: sources.flatMap(independentAwaits).map(awaitsReport),
  };
}

function awaitsReport(waits: ReturnType<typeof independentAwaits>[number]): IndependentAwaits {
  const places = waits.map(({ statement }) => placeOf(statement));
  const names = waits.map(({ name }) => codeOf(name));
  const operands = waits.map(({ operand }) => codeOf(skipOuterExpressions(operand)));
  return {
    place: places[0]!,
    lines: places.map(({ line }) => line),
    together: `const [${names.join(", ")}] = await Promise.all([${operands.join(", ")}]);`,
  };
}

/** `written` gives a place in what the caller wrote, or undefined; `whole` is the cost of all slow places there. */
export function unknownsReport(
  work: UnknownsOfWork,
  { unknowns: ofSources, awaits }: UnknownsOfSources,
  written: <T extends Pick<SourcePlace, "file" | "line" | "column">>(row: T) => T | undefined,
  whole: number,
): UnknownsReport {
  const isWritten = (file: string): boolean => written({ file, line: 1, column: 1 }) !== undefined;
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
