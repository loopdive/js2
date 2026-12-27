// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7707) The Prepared-agreement pins: root test files, verified green on main, that the merge queue runs for a
// change that touches the IR or one of its named seams, even when the change touches no test file. Between
// 2026-11-28 and 2026-12-02 seven src-only merges reddened 18 rows in six such files unseen, because the queue ran
// only the root test files a change adds or modifies.
//
// scripts/prepared-agreement-pins.json is the reviewed manifest (not a glob, which would admit red files: a red pin
// parks every IR PR). scripts/hooks/changed-root-tests.sh owns it: its `--list` adds the pins. Every other reader
// (scripts/select-changed-issue-tests.mjs) goes through this module, so the lists cannot drift.
//
// CLI: changed paths on stdin, one per line; prints the pins they trigger, one per line. `--all` prints every pin
// and reads nothing (changed-root-tests.sh exempts them from its per-shard cap). Exits 1 when a pinned file or a
// file trigger is missing, whatever changed: the change that deletes or renames one fails its own selection, not the
// next IR PR, and a renamed trigger cannot leave the pins silently unfired.

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MANIFEST = join(ROOT, "scripts", "prepared-agreement-pins.json");

/** A pin may supply its own triggers instead of the shared IR list. Directories end in `/`. */
function readPins() {
  return JSON.parse(readFileSync(MANIFEST, "utf8"));
}

/** The pinned test paths. */
export function pinnedPaths(manifest = readPins()) {
  return manifest.files.map((pin) => pin.path);
}

/** The changed paths on stdin, one per line. */
function readStdinPaths() {
  return readFileSync(0, "utf8").split("\n").filter(Boolean);
}

/** Select each suite once, even when several of its triggers changed. */
export function pinsFor(changed, manifest = readPins()) {
  const matches = (trigger) =>
    trigger.endsWith("/") ? changed.some((path) => path.startsWith(trigger)) : changed.includes(trigger);
  const shared = manifest.triggers.some(matches);
  const files = manifest.files.filter(({ triggers }) => triggers?.some(matches) ?? shared);
  return pinnedPaths({ files });
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const manifest = readPins();
  const triggers = [...manifest.triggers, ...manifest.files.flatMap((pin) => pin.triggers ?? [])];
  const missing = [...pinnedPaths(manifest), ...triggers.filter((trigger) => !trigger.endsWith("/"))].filter(
    (path) => !existsSync(join(ROOT, path)),
  );
  if (missing.length) {
    process.stderr.write(`prepared-agreement-pins: pinned or trigger file(s) missing: ${missing.join(", ")}\n`);
    process.exit(1);
  }
  const paths = process.argv[2] === "--all" ? pinnedPaths(manifest) : pinsFor(readStdinPaths(), manifest);
  for (const path of paths) process.stdout.write(`${path}\n`);
}
