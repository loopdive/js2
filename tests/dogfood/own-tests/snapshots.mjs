// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The snapshots that a package stores for its tests, as ubqtest writes them: `exports[`name`] = `text`;`.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ENTRY = /^exports\[`((?:[^`\\]|\\[^])*)`\] = `\n((?:[^`\\]|\\[^])*)\n`$/gm;
const unescape = (text) => text.replace(/\\([`\\r]|\$\{)/g, (_, escaped) => (escaped === "r" ? "\r" : escaped));

/** The stored text by the name of the test, the message of the assertion and its number there. */
export function readSnapshots(root, file) {
  const path = join(root, "ubq-snapshots", `${file}.snap`);
  if (!existsSync(path)) return {};
  const source = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
  return Object.fromEntries([...source.matchAll(ENTRY)].map(([, name, text]) => [unescape(name), unescape(text)]));
}
