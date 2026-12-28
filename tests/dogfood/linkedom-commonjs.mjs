// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Both files import private bindings from the CommonJS build. The worker has
// a different MIME symbol and its public DocumentFragment is not constructible.
// Require every assertion measured in the pinned native suite.
export const commonjsFiles = new Map([
  ["test/html/classes.js", { name: "MIME", path: "shared/symbols.js", required: 68 }],
  ["test/html/document.js", { name: "DocumentFragment", path: "interface/document-fragment.js", required: 34 }],
]);

export function commonjsBindings(files) {
  const imports = ['import linkedom from "./package/cjs/index.js";'];
  const units = files.map(({ file, source }) => {
    const { name, path, required } = commonjsFiles.get(file);
    const binding = `const {${name}} = require('../../cjs/${path}');`;
    if (!source.includes(binding)) throw new Error(`Missing ${name} binding in ${file}`);
    imports.push(`import { ${name} } from "./package/cjs/${path}";`);
    return { file, required, source: source.replace(binding, "") };
  });
  return { imports: imports.join("\n"), units };
}

// 0.18.15's package-lock.json is in the pinned Git checkout, outside the
// registry tarball. Authenticate the lock before npm verifies its dependencies.
export async function withCommonjsPackage(setup, checkout, run) {
  const lock = readFileSync(join(checkout, "package-lock.json"));
  if (
    createHash("sha256").update(lock).digest("hex") !==
    "ce5002cf4112f465fd0decc4a0e61710e6bd7496c2c3bfc90a8fc8f853ad940a"
  )
    throw new Error("LinkeDOM upstream lock integrity mismatch");
  const dir = mkdtempSync(join(tmpdir(), "js2-linkedom-"));
  try {
    const pkg = join(setup.root, "package");
    copyFileSync(join(pkg, "package.json"), join(dir, "package.json"));
    writeFileSync(join(dir, "package-lock.json"), lock);
    execFileSync("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], {
      cwd: dir,
      timeout: 180000,
    });
    cpSync(pkg, join(dir, "package"), { recursive: true });
    return await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
