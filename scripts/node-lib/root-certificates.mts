// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The certificates that Node trusts by itself: Mozilla's, from the C++ file of a checkout, as the text of a binding. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function rootsBinding(checkout: string): string | undefined {
  const path = join(checkout, "src/node_root_certs.h");
  if (!existsSync(path)) return undefined;
  const texts = readFileSync(path, "utf8").match(/"-----BEGIN[^]*?END CERTIFICATE-----"/g)!;
  // Each is a row of C's strings, which are JSON's too.
  const roots = texts.map((text) => (text.match(/".*"/g)!.map((line) => JSON.parse(line)) as string[]).join(""));
  return `"use strict";\nmodule.exports = { BUNDLED_ROOTS: ${JSON.stringify(roots, undefined, 1)} };\n`;
}
