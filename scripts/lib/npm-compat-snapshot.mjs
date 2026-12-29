// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { MIRROR_PAIRS, validateNpmCompatData } from "../check-npm-compat-promotion.mjs";

/** The coordinator uploads three bare JSON files. Never copy a downloaded tree into Pages. */
export function readNpmSnapshot(directory) {
  const [summary, perfRows, perfHistory] = MIRROR_PAIRS.map(([path]) => {
    const file = join(directory, basename(path));
    if (!lstatSync(file).isFile()) throw new Error("Expected npm data file " + file);
    return JSON.parse(readFileSync(file, "utf8"));
  });
  validateNpmCompatData(summary, perfRows, perfHistory);
  return { summary, perfRows, perfHistory };
}

export function writeNpmSnapshot(root, { summary, perfRows, perfHistory }) {
  const files = [summary, perfRows, perfHistory];
  for (const [index, pair] of MIRROR_PAIRS.entries()) {
    const data = JSON.stringify(files[index], null, 2) + "\n";
    for (const path of pair) {
      const output = join(root, path);
      mkdirSync(dirname(output), { recursive: true });
      writeFileSync(output, data);
    }
  }
}
