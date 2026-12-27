// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10099) Turns the visitor's files into what js2 compiles: each file as a module of its own, which the page links with
 * the others when a program starts, or a program with all its files as one module. In both a file finds the others only
 * through a stand-in, which copies what crosses.
 */
import { type FunctionKind, parseFile } from "../../../src/isolate/parse-file.js";
import type * as TS from "typescript";
import { parseDiagnosticsOf } from "../../../src/checker/misread-syntax.js";
import { ts } from "../../../src/ts-api.js";
import {
  CROSSING,
  DOOR,
  doorSource,
  entrySource,
  joinedSource,
  linkedSource,
  type Named,
  systemSource,
} from "./crossing.js";

export type Files = Readonly<Record<string, string>>;

/** A file, its source with full paths, and what it takes from others. */
export interface Unit {
  readonly path: string;
  readonly source: string;
  readonly exports: readonly Named[];
  /** The names it imports, by file. */
  readonly imports: ReadonlyMap<string, readonly string[]>;
}

/** What js2 is given to compile. */
export interface Sources {
  readonly files: Files;
  readonly entry: string;
}

const isPython = (path: string): boolean => path.endsWith(".py");

/** Where the parser finds what `import … from "system"` means. No file of the visitor can have this path. */
const SYSTEM = "node_modules/system.js";
/** JavaScript stands in for a Python file, so its name has to say so. */
const standInOf = (path: string): string => (isPython(path) ? `${path}.js` : path);
const fileOf = (standIn: string): string => standIn.replace(/\.py\.js$/, ".py");

export function readUnit(files: Files, path: string): Unit {
  if (isPython(path)) return readPython(files[path]!, path);
  const known = Object.fromEntries(Object.entries(files).map(([name, text]) => [standInOf(name), text]));
  checkCode(files[path]!, path);
  const { source, imports, exports } = parseFile({ ...known, [SYSTEM]: "" }, path);
  const names = new Map<string, string[]>();
  for (const { from, line } of imports) {
    if (from.name === "*" || from.name === "")
      throw new Error(`${path}:${line} Import functions by their names: import { … } from …`);
    const file = fileOf(from.file);
    names.set(file, [...(names.get(file) ?? []), from.name]);
  }
  return { path, source, imports: names, exports: [...exports].flatMap(([name, kind]) => functionOf(name, kind)) };
}

function functionOf(name: string, kind: unknown): Named[] {
  if (typeof kind !== "object" || kind === null || "refused" in kind || name === "default") return [];
  // What is only passed on: how many arguments it takes stands in another file.
  return [{ name, kind: "parameters" in kind ? (kind as FunctionKind) : { parameters: 8, isVariadic: true } }];
}

/** Python files can be imported and import only Python's own library. */
function readPython(source: string, path: string): Unit {
  const functions = source.matchAll(/^def ([a-z]\w*)\(([^)]*)\)/gm);
  const exports = [...functions].map(([, name, parameters]) => ({
    name: name!,
    kind: { parameters: parameters!.split(",").filter((each) => each.trim()).length },
  }));
  return { path, source, imports: new Map(), exports };
}

/** Names that code of one file could use to get around the stand-ins, and to the door that all files of a program share. */
const REFUSED = new Set(["require", "eval", "Function", DOOR]);

function checkCode(text: string, path: string): void {
  const tree = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const lineAt = (position: number): string => `${path}:${tree.getLineAndCharacterOfPosition(position).line + 1}`;
  const [mistake] = parseDiagnosticsOf(tree);
  if (mistake)
    throw new Error(`${lineAt(mistake.start!)} ${ts.flattenDiagnosticMessageText(mistake.messageText, " ")}`);
  const visit = (node: TS.Node): void => {
    const isNamed = (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && REFUSED.has(node.text);
    // `import(…)` and `import.meta`: in a declaration the word is no node.
    if (isNamed || node.kind === ts.SyntaxKind.ImportKeyword || ts.isMetaProperty(node))
      throw new Error(`${lineAt(node.getStart())} A program here cannot use ${node.getText()}`);
    ts.forEachChild(node, visit);
  };
  visit(tree);
}

/** The program `root` with all it needs, each behind those it imports. */
export function unitsOf(files: Files, root: string): Unit[] {
  const units = new Map<string, Unit>();
  const visit = (path: string): void => {
    if (units.has(path) || path === SYSTEM) return;
    const unit = readUnit(files, path);
    units.set(path, unit);
    [...unit.imports.keys()].forEach(visit);
  };
  visit(root);
  for (const { path, imports } of units.values())
    for (const [from, names] of imports) {
      const missing = names.find(
        (name) => from !== SYSTEM && !units.get(from)!.exports.some((has) => has.name === name),
      );
      if (missing) throw new Error(`${path} imports ${missing}, but ${from} exports no such function`);
    }
  return [...units.values()];
}

/** How the file `from` names the file `to`. */
const between = (from: string, to: string): string => `${"../".repeat(from.split("/").length - 1) || "./"}${to}`;

const OWN = "js2/";
const [CROSSING_FILE, DOOR_FILE, ENTRY_FILE] = [`${OWN}crossing.js`, `${OWN}door.js`, `${OWN}entry.js`];

const frame = (target: string, exports: readonly Named[]): Files => ({
  [CROSSING_FILE]: CROSSING,
  [DOOR_FILE]: doorSource("./crossing.js"),
  [ENTRY_FILE]: entrySource(
    { door: "./door.js", crossing: "./crossing.js", target: between(ENTRY_FILE, target) },
    exports,
  ),
});

/** One file by itself. Only its own text and the names it imports count, so a change of another file leaves it alone. */
export function moduleSources({ path, source, imports, exports }: Unit): Sources {
  const files: Record<string, string> = { ...frame(path, exports), [path]: source };
  for (const [from, names] of imports) {
    const file = standInOf(from);
    const door = between(file, DOOR_FILE);
    files[file] = from === SYSTEM ? systemSource(door, 0) : linkedSource(door, from, names);
  }
  return { files, entry: ENTRY_FILE };
}

/** The program as one module. Every file has a folder of its own, where it finds itself and the stand-ins of others. */
export function programSources(units: readonly Unit[]): Sources {
  const place = new Map(units.map(({ path }, index) => [path, `m${index}/${path}`]));
  const [root] = units;
  const files: Record<string, string> = { ...frame(place.get(root!.path)!, root!.exports) };
  units.forEach(({ path, source, imports }, index) => {
    files[place.get(path)!] = source;
    for (const from of imports.keys()) {
      const file = `m${index}/${standInOf(from)}`;
      files[file] =
        from === SYSTEM
          ? systemSource(between(file, DOOR_FILE), index)
          : joinedSource(
              between(file, CROSSING_FILE),
              between(file, place.get(from)!),
              units.find((unit) => unit.path === from)!.exports,
            );
    }
  });
  return { files, entry: ENTRY_FILE };
}

/** The visitor's file that js2 means by `name`. */
export const originalPath = (name: string): string => name.replace(/^(\.?\/)?(m\d+\/)?/, "");
