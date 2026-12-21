// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

export async function withFakeWasmOpt<T>(script: string, run: (root: string) => Promise<T>): Promise<T> {
  const fakeRoot = mkdtempSync(join(tmpdir(), "js2-wasm-opt-6742-"));
  const fakeWasmOpt = join(fakeRoot, "wasm-opt");
  writeFileSync(
    fakeWasmOpt,
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args.includes("--help")) { console.log("--disable-compact-imports"); process.exit(0); }
${script}
`,
  );
  chmodSync(fakeWasmOpt, 0o755);
  const previousPath = process.env.PATH;
  process.env.PATH = [fakeRoot, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter);
  try {
    return await run(fakeRoot);
  } finally {
    if (previousPath === undefined) Reflect.deleteProperty(process.env, "PATH");
    else process.env.PATH = previousPath;
    rmSync(fakeRoot, { recursive: true, force: true });
  }
}
