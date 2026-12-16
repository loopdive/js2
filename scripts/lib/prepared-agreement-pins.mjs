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
// CLI: changed paths on stdin, one per line; prints the pins they trigger, one per line. Exits 1 when a pinned file
// is missing, whatever changed: the change that deletes or renames a pin fails its own selection, not the next IR PR.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MANIFEST = join(ROOT, "scripts", "prepared-agreement-pins.json");

/** The manifest: `triggers` (a path, or a directory ending in `/`) and `files` ({ path, seconds }). */
function readPins() {
  return JSON.parse(readFileSync(MANIFEST, "utf8"));
}

/** The pinned test paths. */
export function pinnedPaths(manifest = readPins()) {
  return manifest.files.map((pin) => pin.path);
}

/** The pinned test paths when any of `changed` matches a trigger, else none. */
export function pinsFor(changed, manifest = readPins()) {
  const triggers = (path) =>
    manifest.triggers.some((trigger) => (trigger.endsWith("/") ? path.startsWith(trigger) : path === trigger));
  return changed.some(triggers) ? pinnedPaths(manifest) : [];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const manifest = readPins();
  const missing = pinnedPaths(manifest).filter((path) => !existsSync(join(ROOT, path)));
  if (missing.length) {
    process.stderr.write(`prepared-agreement-pins: pinned file(s) missing: ${missing.join(", ")}\n`);
    process.exit(1);
  }
  const changed = readFileSync(0, "utf8").split("\n").filter(Boolean);
  for (const path of pinsFor(changed, manifest)) process.stdout.write(`${path}\n`);
}
