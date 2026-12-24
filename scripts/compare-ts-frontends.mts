// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8939) Parses and checks the same programs with TypeScript 5 and TypeScript 7 and compares the answers and the time.
 *
 * TypeScript 5's side is the compiler's own `analyzeSource`. TypeScript 7 gets every file of that program, the library
 * included, and the same options, so a difference comes from the parser or the checker and not from the input.
 *
 * Usage: npx tsx scripts/compare-ts-frontends.mts [--test262 <every nth test>] [--json <file>] [--runs <n>]
 *                                                [--only <substring of program names>] [--without-jsdoc]
 *
 * `--without-jsdoc` turns JSDoc into plain comments on both sides, as standalone compiles read it.
 */
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import ts5 from "typescript";
import { SyntaxKind as Kind7 } from "typescript7/ast";
import { createFileSystem, createFileSystemFromSnapshot, createFileSystemLayer } from "typescript7/fs";
import {
  API,
  type Program as Program7,
  type Snapshot,
  TypeFlags as Flags7,
  type Type as Type7,
} from "typescript7/sync";
import type { Node as Node7 } from "typescript7/ast";
import { analyzeSource } from "../src/checker/index.js";

const { values: args } = parseArgs({
  options: {
    test262: { type: "string", default: "50" },
    runs: { type: "string", default: "5" },
    only: { type: "string", default: "" },
    "without-jsdoc": { type: "boolean", default: false },
    json: { type: "string" },
  },
});

interface Input {
  readonly group: string;
  readonly path: string;
}

/** Same length, so positions stay. */
function sourceOf({ path }: Input): string {
  const text = readFileSync(path, "utf8");
  return args["without-jsdoc"] ? text.replaceAll(/\/\*\*(?!\/)/g, "/* ") : text;
}

const GROUPS: Record<string, readonly string[]> = {
  "TypeScript programs": ["website/playground/examples/**/*.ts", "benchmarks/suites/*.ts", "tests/fixtures/*.ts"],
  "JavaScript programs": ["website/playground/examples/**/*.js", "tests/dogfood/fixtures/**/*.js"],
  "npm packages": [
    "node_modules/acorn/dist/acorn.js",
    "node_modules/lodash/lodash.js",
    "node_modules/marked/lib/marked.esm.js",
    "node_modules/react/cjs/react.development.js",
    "node_modules/three/build/three.core.js",
  ],
};

function inputs(): Input[] {
  const files = (group: string, patterns: readonly string[]) =>
    globSync([...patterns])
      .filter((path) => !/\.d\.ts$|normalize-ucd17/.test(path)) // The latter are tables of characters.
      .sort()
      .map((path) => ({ group, path }));
  const every = Number(args.test262);
  const official = every > 0 ? files("test262", ["test262/test/{language,built-ins}/**/*.js"]) : [];
  return [
    ...Object.entries(GROUPS).flatMap(([group, patterns]) => files(group, patterns)),
    ...official.filter(({ path }, index) => index % every === 0 && !path.includes("_FIXTURE")),
  ].filter(({ path }) => path.includes(args.only));
}

// ── TypeScript 7 ─────────────────────────────────────────────────────

const api = new API({ cwd: "/" });
const rooted = (name: string): string => (name.startsWith("/") ? name : `/${name}`);

/**
 * One snapshot per set of library files. A program then sends only its own text, and the snapshot's own program keeps
 * the parsed library alive, as the compiler's cache does for TypeScript 5.
 */
const librarySnapshots = new Map<string, Snapshot>();

function program7(program: ts5.Program, input: string): { program: Program7; dispose(): void } {
  const files = program.getSourceFiles().map((file) => [rooted(file.fileName), file.text] as const);
  const library = files.filter(([name]) => name !== input);
  const key = library.map(([name, text]) => `${name}:${text.length}`).join();
  const compilerOptions = { ...(program.getCompilerOptions() as object), noLib: true };
  let base = librarySnapshots.get(key);
  if (!base) {
    base = api.createSnapshot({
      fileSystem: createFileSystem(library),
      createPrograms: [{ rootFiles: library.map(([name]) => name), compilerOptions }],
    });
    librarySnapshots.set(key, base);
  }
  const layer = createFileSystemLayer(files.filter(([name]) => name === input));
  const snapshot = api.createSnapshot({
    fileSystem: createFileSystemFromSnapshot(base, layer),
    createPrograms: [{ rootFiles: files.map(([name]) => name), compilerOptions }],
  });
  return { program: snapshot.operation.createdPrograms[0], dispose: () => snapshot.dispose() };
}

const diagnostics7 = (program: Program7, input: string) => [
  ...program.getSyntacticDiagnostics(input),
  ...program.getSemanticDiagnostics(input),
];

// ── Comparison ───────────────────────────────────────────────────────

/** A kind's own name, not one of the `First…`/`Last…` range markers that share its number. */
function kindNames(kinds: object): Map<number, string> {
  const names = new Map<number, string>();
  for (const [name, value] of Object.entries(kinds))
    if (typeof value === "number" && !/^(First|Last)[A-Z]/.test(name) && !names.has(value)) names.set(value, name);
  return names;
}
const names5 = kindNames(ts5.SyntaxKind).set(ts5.SyntaxKind.EndOfFileToken, "EndOfFile");
const names7 = kindNames(Kind7);

const describe5 = (node: ts5.Node): string => `${names5.get(node.kind)} ${node.pos}-${node.end}`;
const describe7 = (node: Node7): string => `${names7.get(node.kind)} ${node.pos}-${node.end}`;

/** The nodes both trees hold, and where the trees part. */
function pairTrees(root5: ts5.Node, root7: Node7): { pairs: [ts5.Node, Node7][]; differences: string[] } {
  const pairs: [ts5.Node, Node7][] = [];
  const differences: string[] = [];
  const pending: [ts5.Node, Node7][] = [[root5, root7]];
  for (let next = pending.pop(); next; next = pending.pop()) {
    pairs.push(next);
    const children5: ts5.Node[] = [];
    const children7: Node7[] = [];
    ts5.forEachChild(next[0], (child) => void children5.push(child));
    next[1].forEachChild((child) => void children7.push(child));
    const left = children5.map(describe5);
    const right = children7.map(describe7);
    const only5 = left.filter((child) => !right.includes(child));
    const only7 = right.filter((child) => !left.includes(child));
    if (only5.length + only7.length > 0)
      differences.push(`${describe5(next[0])}: [${only5.join(", ")}] / [${only7.join(", ")}]`);
    left.forEach((child, index) => {
      const same = right.indexOf(child);
      if (same >= 0) pending.push([children5[index]!, children7[same]!]);
    });
  }
  return { pairs, differences };
}

const CATEGORIES = [
  "Any",
  "Unknown",
  "Never",
  "Undefined",
  "Void",
  "Null",
  "StringLike",
  "NumberLike",
  "BigIntLike",
  "BooleanLike",
  "ESSymbolLike",
  "TypeParameter",
  "Union",
  "Object",
] as const;
const category = (flags: number, enumeration: Record<string, string | number>): string =>
  CATEGORIES.find((name) => (flags & Number(enumeration[name])) !== 0) ?? "other";

const words = (type: string): string => (type.match(/"(?:[^"\\]|\\.)*"|[\w$.]+/g) ?? []).sort().join(" ");

const VERDICTS = ["same", "other order", "other detail", "any in TS7", "any in TS5", "conflict"] as const;
type TypeVerdict = (typeof VERDICTS)[number];

function typeVerdict(text5: string, category5: string, text7: string, category7: string): TypeVerdict {
  if (text5 === text7) return "same";
  if (words(text5) === words(text7)) return "other order";
  if (category5 === category7) return "other detail";
  if (category7 === "Any") return "any in TS7";
  return category5 === "Any" ? "any in TS5" : "conflict";
}

/** Errors TypeScript 7 reports under another number, because its advice after "Cannot find …" differs. */
const SAME_ERROR = new Map([
  [2792, 2307],
  [2580, 2591],
]);

interface Comparison extends Input {
  readonly bytes: number;
  readonly nodes: number;
  readonly treeDifferences: string[];
  readonly errorsOnlyIn5: string[];
  readonly errorsOnlyIn7: string[];
  readonly types: Partial<Record<TypeVerdict, number>>;
  readonly typeDifferences: string[];
}

function compareTypes(pairs: [ts5.Node, Node7][], checker5: ts5.TypeChecker, program: Program7) {
  const { checker } = program.getProject();
  const asked = pairs.filter(([node]) => ts5.isExpression(node) || ts5.isIdentifier(node));
  const answers: Type7[] = asked.length ? checker.getTypeAtLocation(asked.map(([, node]) => node)) : [];
  const distinct = [...new Map(answers.map((type) => [type.id, type])).values()];
  const flags = ts5.TypeFormatFlags.NoTruncation;
  const texts = new Map(distinct.map((type) => [type.id, checker.typeToString(type, undefined, flags)]));
  const types: Partial<Record<TypeVerdict, number>> = {};
  const typeDifferences: string[] = [];
  asked.forEach(([node], index) => {
    const type5 = checker5.getTypeAtLocation(node);
    const type7 = answers[index]!;
    const text5 = checker5.typeToString(type5, undefined, flags);
    const text7 = texts.get(type7.id)!;
    const verdict = typeVerdict(text5, category(type5.flags, ts5.TypeFlags), text7, category(type7.flags, Flags7));
    types[verdict] = (types[verdict] ?? 0) + 1;
    if (verdict !== "same" && verdict !== "other order")
      typeDifferences.push(
        `${verdict} | ${node.getText().slice(0, 60)} @${node.getStart()} | ${text5.slice(0, 160)} | ${text7.slice(0, 160)}`,
      );
  });
  return { types, typeDifferences };
}

function compare(source: Input): Comparison {
  const { group, path } = source;
  const text = sourceOf(source);
  const input = rooted(path);
  const analysis = analyzeSource(text, input);
  const { program, dispose } = program7(analysis.program, input);
  try {
    const { pairs, differences } = pairTrees(analysis.sourceFile, program.getSourceFile(input)!);
    const errors5 = analysis.diagnostics
      .filter((error) => error.file === analysis.sourceFile)
      .map((error) => `${SAME_ERROR.get(error.code) ?? error.code}@${error.start}`);
    const errors7 = diagnostics7(program, input).map((error) => `${error.code}@${error.pos}`);
    return {
      group,
      path,
      bytes: text.length,
      nodes: pairs.length,
      treeDifferences: differences,
      errorsOnlyIn5: errors5.filter((error) => !errors7.includes(error)),
      errorsOnlyIn7: errors7.filter((error) => !errors5.includes(error)),
      ...compareTypes(pairs, analysis.checker, program),
    };
  } finally {
    dispose();
  }
}

// ── Time ─────────────────────────────────────────────────────────────

const median = (values: number[]): number => values.sort((a, b) => a - b)[values.length >> 1]!;

function timed(run: () => void): number {
  const start = performance.now();
  run();
  return performance.now() - start;
}

/** Parse, bind and check one program and read its tree, as a compile does, in milliseconds. */
function time(source: Input): { ts5: number; ts7: number } {
  const text = sourceOf(source);
  const input = rooted(source.path);
  const walk = (node: Node7): void => void node.forEachChild(walk);
  const runs = Array.from({ length: Number(args.runs) });
  const { program } = analyzeSource(text, input);
  return {
    ts5: median(runs.map(() => timed(() => analyzeSource(text, input)))),
    ts7: median(
      runs.map(() =>
        timed(() => {
          api.clearSourceFileCache();
          const second = program7(program, input);
          diagnostics7(second.program, input);
          walk(second.program.getSourceFile(input)!);
          second.dispose();
        }),
      ),
    ),
  };
}

// ── Report ───────────────────────────────────────────────────────────

const results: (Comparison & { milliseconds: { ts5: number; ts7: number } })[] = [];
const failures: string[] = [];
for (const input of inputs()) {
  try {
    const comparison = compare(input);
    results.push({ ...comparison, milliseconds: time(input) });
  } catch (error) {
    failures.push(`${input.path}: ${error instanceof Error ? error.message.slice(0, 300) : String(error)}`);
  }
}
for (const snapshot of librarySnapshots.values()) snapshot.dispose();
api.close();

const count = <T,>(items: readonly T[], test: (item: T) => boolean): number => items.filter(test).length;
const total = (items: readonly Comparison[], verdict: TypeVerdict): number =>
  items.reduce((sum, item) => sum + (item.types[verdict] ?? 0), 0);
console.table(
  Object.fromEntries(
    Object.entries(Object.groupBy(results, ({ group }) => group)).map(([group, items = []]) => [
      group,
      {
        programs: items.length,
        "same tree": count(items, (item) => item.treeDifferences.length === 0),
        "same errors": count(items, (item) => item.errorsOnlyIn5.length + item.errorsOnlyIn7.length === 0),
        ...Object.fromEntries(VERDICTS.map((verdict) => [verdict, total(items, verdict)])),
        "ms TS5": Math.round(items.reduce((sum, item) => sum + item.milliseconds.ts5, 0)),
        "ms TS7": Math.round(items.reduce((sum, item) => sum + item.milliseconds.ts7, 0)),
      },
    ]),
  ),
);
if (failures.length) console.log(`${failures.length} programs could not be compared:\n${failures.join("\n")}`);
if (args.json) writeFileSync(args.json, JSON.stringify({ results, failures }, null, 1));
