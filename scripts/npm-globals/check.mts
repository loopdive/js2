// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9067) npx tsx check.mts <package> <directory> [--guarded]: what a package installed in the directory can change of
 * what it did not make, as one line of JSON. No finding but of the kind `use` is a proof that it changes nothing, under
 * the assumptions that `plan/issues/9067-audit-of-shared-objects.md` lists. With `--guarded` the proof counts on a
 * run-time guard for keys that the code does not spell.
 */
import { resolve } from "node:path";
import { auditSource } from "./audit-source.mts";
import { linkPackage } from "./link.mts";

const [specifier, directory, mode] = process.argv.slice(2);
if (!specifier || !directory) throw new Error("usage: check.mts <package> <directory> [--guarded]");
const { text, placeOf } = await linkPackage(specifier, resolve(directory));
const findings = auditSource(text, mode === "--guarded").map(({ at, ...finding }) => ({
  ...finding,
  place: placeOf(at.getStart()),
  text: at.getText().replace(/\s+/g, " ").slice(0, 120),
}));
console.log(JSON.stringify({ specifier, findings }));
