// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Installs the pinned packages of the npm corpus into `.tmp/npm-corpus`, without running their scripts. */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const INSTALL = resolve(HERE, "../../.tmp/npm-corpus");

mkdirSync(INSTALL, { recursive: true });
for (const file of ["package.json", "package-lock.json"]) copyFileSync(join(HERE, file), join(INSTALL, file));
execFileSync("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--legacy-peer-deps"], {
  cwd: INSTALL,
  stdio: "inherit",
});
