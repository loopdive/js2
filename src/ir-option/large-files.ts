// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10208) The large modules of a program as pieces that can be compiled apart, as its packages are. */
import { normalizeMultiFileName } from "../checker/multi-file-paths.js";
import type { FileOrigin } from "./edited-text.js";
import { cutOf } from "./file-cut.js";
import { piecesOf } from "./file-pieces.js";
import type { ModuleGraph, ProgramFiles, ProgramModule } from "./module-graph.js";

/** The module that a piece comes from, which has the name of its last piece. */
export interface PieceOrigin extends FileOrigin {
  /** The first of the files that are compiled together with this one. */
  readonly group: string;
}

export interface CutFiles {
  readonly program: ProgramFiles;
  /** `FileOrigins` of the pieces. */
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
    origins.set(normalizeMultiFileName(besides("names")), { file, group: names[0]! });
    for (const [piece, edited] of written.pieces.entries()) {
      const name = names[piece]!;
      files[name] = edited.text;
      resolutions[name] = { ...program.resolutions?.[file], ...own };
      origins.set(normalizeMultiFileName(name), { file, group: name, edited });
    }
  }
  return origins.size === 0 ? { program, origins } : { program: { ...program, files, resolutions }, origins };
}
