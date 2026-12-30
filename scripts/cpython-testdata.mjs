// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The same pythontest.net archive supplies native and embedded CPython's test/data cache. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = "pythontestdotnet-a226968296ab3054903aa4d0b453714310ebf3e7/www";
const digest = "34c0e7963286aa3f48916b960a9a728d530eb025f582ecc8e01bc656df1a091f";

export function testData(archive) {
  const input = readFileSync(archive);
  if (createHash("sha256").update(input).digest("hex") !== digest)
    throw new Error("Unexpected pythontest.net archive SHA-256");
  const dir = mkdtempSync(join(tmpdir(), "cpython-data-"));
  try {
    execFileSync("tar", ["-xzf", "-", "-C", dir, root + "/hashlib/", root + "/unicode/"], { input });
    // test.support.open_urlresource uses the basename even for versioned data.
    const files = new Map();
    for (const folder of ["hashlib", "unicode", "unicode/16.0.0"]) {
      const path = join(dir, root, folder);
      for (const entry of readdirSync(path, { withFileTypes: true })) {
        if (!entry.isFile() || entry.name === "LICENSE.txt") continue;
        if (files.has(entry.name)) throw new Error("Duplicate CPython test input: " + entry.name);
        files.set(entry.name, readFileSync(join(path, entry.name)));
      }
    }
    if (files.size !== 24) throw new Error("Incomplete CPython test inputs");
    return files;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function install(archive, directory) {
  const pending = [];
  for (const [name, data] of testData(archive)) {
    const path = join(directory, name);
    const prior = lstatSync(path, { throwIfNoEntry: false });
    if (!prior) pending.push([path, data]);
    else if (!prior.isFile() || !readFileSync(path).equals(data))
      throw new Error("Conflicting CPython test input: " + name);
  }
  for (const [path, data] of pending) writeFileSync(path, data, { flag: "wx" });
  console.log("New CPython test inputs:", pending.length);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 4) throw new Error("Usage: node cpython-testdata.mjs ARCHIVE Lib/test/data");
  install(process.argv[2], process.argv[3]);
}
