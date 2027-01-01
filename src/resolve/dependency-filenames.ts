// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import * as path from "path";
import { virtualFilename } from "../shared/contracts/virtual-filename.js";
import { projectGuestFilename } from "./keyed-project-graph.js";
import { packageOfFile } from "./module-specifiers.js";

/**
 * In a private Node program an installed dependency can live outside the entry directory.
 * Give packages reached by name a guest identity. Keep store paths out of the result, even
 * with two installations of one package. This neither mounts files nor grants access to siblings.
 */
export class DependencyFilenames {
  readonly #roots = new Map<string, number>();
  readonly #occupied = new Set<string>();
  readonly names = new Map<string, string>();

  /** A guest name can be observable without loading the file. */
  reserve(filename: string): void {
    this.#occupied.add(filename.split("/", 2)[1]!);
  }

  resolved(specifier: string, file: string): void {
    const installed = installation(file);
    if (!installed) return;
    const { name, root } = installed;
    if (specifier !== name && !specifier.startsWith(name + "/")) return;
    if (!this.#roots.has(root)) this.#roots.set(root, this.#roots.size);
  }

  assign(project: string, files: ReadonlyMap<string, unknown>, seeded: readonly string[] = []): void {
    if (!this.#roots.size) return;
    for (const filename of seeded) this.reserve(filename);
    const pending = new Map<string, string>();
    for (const file of files.keys()) {
      const guest = projectGuestFilename(project, file);
      if (guest) {
        this.reserve(guest);
        continue;
      }
      const installed = installation(file);
      if (!installed) continue;
      const ordinal = this.#roots.get(installed.root);
      if (ordinal !== undefined) pending.set(file, ordinal + "/node_modules" + installed.local);
    }
    let prefix = ".dependencies";
    while (this.#occupied.has(prefix)) prefix += "_";
    for (const [file, name] of pending) this.names.set(file, "/" + prefix + "/" + name);
  }
}

/** Only the suffix below the innermost node_modules can contribute to a guest name. */
export function installation(file: string) {
  const marker = path.sep + "node_modules" + path.sep;
  const index = file.lastIndexOf(marker);
  if (index < 0) return;
  const start = index + marker.length;
  const name = packageOfFile(file)?.split(path.sep).join("/");
  const local = virtualFilename(file.slice(start).split(path.sep).join("/"));
  if (!name || name.startsWith(".") || !local?.startsWith("/" + name + "/")) return;
  return { name, local, root: file.slice(0, start + name.length) };
}
