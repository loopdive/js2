// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Groups the files of a program into boxes and finds what each box needs from the others. */

import { parseFile, type FunctionKind, type ImportedName, type ParsedFile } from "./parse-file.js";

/** A function with the most arguments it looks at, or a value, which is copied once. */
export type ExportKind = FunctionKind | "value";

export interface Export extends ImportedName {
  kind: ExportKind;
}

/** Files that share a memory. */
export interface Box {
  name: string;
  /** Their sources by file, with the full relative path in place of each import's specifier. */
  files: Map<string, string>;
  /** What its files import from other boxes. */
  imports: ImportedName[];
  /** What other boxes import from it. For the first file of the program, that file's exports come first. */
  exports: Export[];
}

/** The boxes that the file `entry` needs, each behind those it imports from. `boxOf` names the box of a file. */
export function moduleGraph(
  files: Readonly<Record<string, string>>,
  entry: string,
  boxOf: (file: string) => string,
): Box[] {
  const parsed = new Map<string, ParsedFile>();
  const boxes = new Map<string, Box>();
  const visit = (file: string): void => {
    if (parsed.has(file)) return;
    const result = parseFile(files, file);
    parsed.set(file, result);
    boxAt(boxes, boxOf(file)).files.set(file, result.source);
    for (const { from } of result.imports) visit(from.file);
  };
  visit(entry);

  const share = (exported: ImportedName, refuse: (reason: string) => never) => {
    const kind = exportKind(parsed, exported, refuse);
    const { exports } = boxes.get(boxOf(exported.file))!;
    if (!exports.some((known) => isSame(known, exported))) exports.push({ ...exported, kind });
  };
  for (const name of parsed.get(entry)!.exports.keys()) {
    share({ file: entry, name }, (reason) => refuseAt(entry, 1, reason));
  }
  for (const [file, { imports }] of parsed) {
    const box = boxes.get(boxOf(file))!;
    for (const { from, line } of imports) {
      if (boxOf(from.file) === box.name) continue;
      share(from, (reason) => refuseAt(file, line, reason));
      if (!box.imports.some((known) => isSame(known, from))) box.imports.push(from);
    }
  }
  return inOrder(boxes, boxOf(entry), boxOf);
}

function boxAt(boxes: Map<string, Box>, name: string): Box {
  // As UTF-8, names that are not well formed can become equal.
  if (/\p{Surrogate}/u.test(name)) throw new Error(`Cannot name a box ${JSON.stringify(name)}`);
  let box = boxes.get(name);
  if (!box) boxes.set(name, (box = { name, files: new Map(), imports: [], exports: [] }));
  return box;
}

/** Follows exports that pass on what another file exports. */
function exportKind(
  parsed: ReadonlyMap<string, ParsedFile>,
  exported: ImportedName,
  refuse: (reason: string) => never,
): ExportKind {
  const followed: ImportedName[] = [];
  for (let at = exported; ; ) {
    if (at.name === "*") return refuse("import * as a namespace");
    if (at.name === "") return refuse("import without names");
    // The name goes into generated source.
    if (!/^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(at.name)) return refuse(`the name ${JSON.stringify(at.name)}`);
    if (followed.some((known) => isSame(known, at))) return refuse(`${at.name} is only exported in a circle`);
    followed.push(at);
    const found = parsed.get(at.file)!.exports.get(at.name);
    if (!found) return refuse(`${at.file} has no export ${at.name} that can be found without running it`);
    if (found === "value" || "parameters" in found) return found;
    if ("refused" in found) return refuse(found.refused);
    at = found;
  }
}

function inOrder(boxes: ReadonlyMap<string, Box>, first: string, boxOf: (file: string) => string): Box[] {
  const ordered = new Set<Box>();
  const open = new Set<string>();
  const visit = (name: string) => {
    const box = boxes.get(name)!;
    if (ordered.has(box)) return;
    // A cycle would let a box be entered again while it waits for a call.
    if (open.has(name)) throw new Error(`Cannot isolate files that import each other: ${[...open, name].join(" -> ")}`);
    open.add(name);
    for (const { file } of box.imports) visit(boxOf(file));
    open.delete(name);
    ordered.add(box);
  };
  visit(first);
  return [...ordered];
}

const isSame = (a: ImportedName, b: ImportedName): boolean => a.file === b.file && a.name === b.name;

function refuseAt(file: string, line: number, reason: string): never {
  throw new Error(`Cannot isolate ${file}:${line}: ${reason}`);
}
