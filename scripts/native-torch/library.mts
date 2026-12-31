// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** PyTorch's kernels for a native program, out of the PyTorch that a Python interpreter has. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { NativeLibrary } from "../../src/native/build-executable.js";
import { PYTORCH } from "../../src/shared/contracts/compiled-functions.js";

/** The kernels themselves are those of the example with Wasmtime. */
const EXAMPLE = fileURLToPath(new URL("../../examples/python-wasmtime-host/", import.meta.url));
const SOURCES = [join(EXAMPLE, "src/kernels.cpp"), fileURLToPath(new URL("kernels.cpp", import.meta.url))];

/** Compiles the kernels for as long as `use` runs. */
export function withTorch(python: string, use: (library: NativeLibrary) => void): void {
  const answer = execFileSync(python, [join(EXAMPLE, "torch-paths.py")], { encoding: "utf8" });
  const paths = (kind: string): string[] =>
    answer.split("\n").flatMap((line) => (line.startsWith(`${kind} `) ? [line.slice(kind.length + 1)] : []));
  const folder = mkdtempSync(join(tmpdir(), "js2-torch-"));
  try {
    const objects = SOURCES.map((source, index) => {
      const object = join(folder, `${index}.o`);
      const include = paths("include").flatMap((path) => ["-isystem", path]);
      execFileSync(process.env.CXX ?? "c++", ["-std=c++20", "-O2", "-w", ...include, "-c", source, "-o", object]);
      return object;
    });
    const libraries = paths("lib").flatMap((path) => [`-L${path}`, `-Wl,-rpath,${path}`]);
    // The folders are for the libraries that PyTorch's need too.
    const forAll = process.platform === "linux" ? ["-Wl,--disable-new-dtags"] : [];
    const standard = process.platform === "darwin" ? "-lc++" : "-lstdc++";
    use({ module: PYTORCH, link: [...objects, ...libraries, ...forAll, "-ltorch_cpu", "-lc10", standard] });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
