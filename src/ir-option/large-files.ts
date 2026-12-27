// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10208) The large modules of a program as pieces that can be compiled apart, as its packages are. */
import type { EditedText, Place } from "./edited-text.js";
import { cutOf } from "./file-cut.js";
import { piecesOf } from "./file-pieces.js";
import type { ModuleGraph, ProgramFiles, ProgramModule } from "./module-graph.js";

/** Where a piece of a module comes from. */
export interface PieceOrigin {
  /** The module, and the name of its last piece. */
  readonly file: string;
  /** The first of the files that are compiled together with this one. */
  readonly group: string;
  readonly locate?: EditedText["locate"];
}

export interface CutFiles {
  readonly program: ProgramFiles;
  readonly origins: ReadonlyMap<string, PieceOrigin>;
}

/** Whether `module` is loaded by one that it requests itself, which can then run before it. */
function isInCircle(module: ProgramModule): boolean {
  const seen = new Set<ProgramModule>();
  const waiting = [module];
  for (let from = waiting.pop(); from; from = waiting.pop())
    for (const { module: requested } of from.requests) {
      if (requested === module) return true;
      if (seen.has(requested)) continue;
      seen.add(requested);
      waiting.push(requested);
    }
  return false;
}

/** The program with the modules of `graph` that are large cut into pieces. The last piece of a module has its name. */
export function withFilesCut(program: ProgramFiles, modules: Iterable<ProgramModule>, pieceSize?: number): CutFiles {
  const files = { ...program.files };
  const resolutions = { ...program.resolutions };
  const origins = new Map<string, PieceOrigin>();
  for (const module of modules) {
    const cut = isInCircle(module) ? undefined : cutOf(module.source, pieceSize);
    if (!cut) continue;
    const { file } = module;
    const besides = (what: string | number): string => file.replace(/([^/]*?)(\.[^./]+)?$/, `$1 <${what}>$2`);
    const written = piecesOf(module.source, cut, besides("names"), besides);
    if (!written) continue;
    const names = written.pieces.map((_, piece) => (piece === cut.last ? file : besides(piece)));
    const own = Object.fromEntries([besides("names"), ...names.slice(0, -1)].map((name) => [name, name]));
    files[besides("names")] = written.shared;
    origins.set(besides("names"), { file, group: names[0]! });
    for (const [piece, { text, locate }] of written.pieces.entries()) {
      const name = names[piece]!;
      files[name] = text;
      resolutions[name] = { ...program.resolutions?.[file], ...own };
      origins.set(name, { file, group: name, locate });
    }
  }
  return origins.size === 0 ? { program, origins } : { program: { ...program, files, resolutions }, origins };
}

/** `row` in the module that its file is a piece of. */
export function placeInWhole<Row extends Place>(origins: CutFiles["origins"], row: Row): Row {
  const origin = row.file === undefined ? undefined : origins.get(row.file);
  return origin ? { ...(origin.locate?.(row) ?? row), file: origin.file } : row;
}
