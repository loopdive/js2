// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) One graph walk probes many extensions of the same import. Once enough
// lookups land in a physical source directory, read its names together. A new
// graph (including the next watch check) starts again with an empty index.
import * as path from "node:path";
import { getDefaultEnvironment } from "../env.js";

const afterProbes = 32;

interface Directory {
  probes: number;
  entries?: Map<string, boolean>;
  folded?: Set<string>;
}

function list(dir: string, directory: Directory) {
  try {
    const entries = new Map<string, boolean>();
    const folded = new Set<string>();
    let ascii = true;
    for (const entry of getDefaultEnvironment().fs!.readdirSync(dir, { withFileTypes: true })) {
      entries.set(entry.name, entry.isFile());
      if (/[^ -~]/.test(entry.name)) ascii = false;
      folded.add(entry.name.toLowerCase());
    }
    directory.entries = entries;
    // On a case-insensitive volume a spelling we didn't see can still be a
    // file. Let the filesystem decide case collisions and Unicode aliases.
    if (ascii) directory.folded = folded;
  } catch {
    // A directory can be searchable but unreadable. Keep using individual probes.
  }
}

export class ProjectFiles {
  private readonly paths = new Map<string, string>();
  private readonly directories = new Map<string, Directory>();
  private readonly directoryChecks = new Map<string, boolean>();

  readonly realpath = (file: string): string => {
    const known = this.paths.get(file);
    if (known !== undefined) return known;
    try {
      const resolved = getDefaultEnvironment().fs!.realpathSync(file);
      if (path.isAbsolute(file)) this.paths.set(file, resolved);
      this.paths.set(resolved, resolved);
      if (path.sep === "/" && path.isAbsolute(resolved)) {
        const dir = path.dirname(resolved);
        if (!this.directories.has(dir)) this.directories.set(dir, { probes: 0 });
      }
      return resolved;
    } catch {
      return file;
    }
  };

  isDirectory(dir: string): boolean {
    const known = this.directoryChecks.get(dir);
    if (known !== undefined) return known;
    const slash = dir.lastIndexOf("/");
    if (slash > 0 && this.directories.get(dir.slice(0, slash))?.entries?.get(dir.slice(slash + 1))) return false;
    try {
      const answer = getDefaultEnvironment().fs!.statSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;
      this.directoryChecks.set(dir, answer);
      return answer;
    } catch {
      return false;
    }
  }

  isFile(file: string): boolean {
    const slash = file.lastIndexOf("/");
    const dir = slash > 0 ? file.slice(0, slash) : "";
    const directory = this.directories.get(dir);
    if (directory) {
      if (++directory.probes === afterProbes) list(dir, directory);
      if (directory.entries) {
        const name = file.slice(slash + 1);
        const regular = directory.entries.get(name);
        if (regular) {
          // A regular file under a physical parent has no more links to follow.
          this.paths.set(file, file);
          return true;
        }
        if (
          regular === undefined &&
          directory.folded &&
          /^[a-zA-Z0-9._-]+$/.test(name) &&
          name !== "." &&
          name !== ".." &&
          !directory.folded.has(name.toLowerCase())
        )
          return false;
      }
    }
    try {
      return getDefaultEnvironment().fs!.statSync(file, { throwIfNoEntry: false })?.isFile() === true;
    } catch {
      return false;
    }
  }
}
