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
  readonly names = new Map<string, string>();

  resolved(specifier: string, file: string): void {
    const installed = installation(file);
    if (!installed) return;
    const { name, root } = installed;
    if (specifier !== name && !specifier.startsWith(name + "/")) return;
    if (!this.#roots.has(root)) this.#roots.set(root, this.#roots.size);
  }

  assign(project: string, files: ReadonlyMap<string, unknown>): void {
    if (!this.#roots.size) return;
    const occupied = new Set<string>();
    const pending = new Map<string, string>();
    for (const file of files.keys()) {
      const guest = projectGuestFilename(project, file);
      if (guest) {
        occupied.add(guest.split("/")[1]!);
        continue;
      }
      const installed = installation(file);
      if (!installed) continue;
      const ordinal = this.#roots.get(installed.root);
      if (ordinal !== undefined) pending.set(file, ordinal + "/node_modules" + installed.local);
    }
    let prefix = ".dependencies";
    while (occupied.has(prefix)) prefix += "_";
    for (const [file, name] of pending) this.names.set(file, "/" + prefix + "/" + name);
  }
}

/** Only the suffix below the innermost node_modules can contribute to a guest name. */
function installation(file: string) {
  const marker = path.sep + "node_modules" + path.sep;
  const index = file.lastIndexOf(marker);
  if (index < 0) return;
  const start = index + marker.length;
  const name = packageOfFile(file)?.split(path.sep).join("/");
  const local = virtualFilename(file.slice(start).split(path.sep).join("/"));
  if (!name || name.startsWith(".") || !local?.startsWith("/" + name + "/")) return;
  return { name, local, root: file.slice(0, start + name.length) };
}
