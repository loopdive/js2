// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Compile a Rust file and run it: `pnpm run rust <file.rs> [--out <file.wasm>] [--mir <file.json>] [--native <program>]`.
 * With `--mir` it stops at what `src/frontend/rust/` reads. The first call builds the toolchain (about 20 s).
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { WASI } from "node:wasi";
import { compileRust } from "../src/compiler/rust-program.js";
import { RustCompileError } from "../src/frontend/rust/diagnostics.js";
import { buildExecutable } from "../src/native/build-executable.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string" },
    mir: { type: "string" },
    native: { type: "string" },
    library: { type: "boolean", default: false },
  },
});
const [file, ...args] = positionals;
if (!file) {
  console.error(
    "usage: run-rust.mts <file.rs> [--library] [--out <file.wasm>] [--mir <file.json>] [--native <program>] [-- arguments]",
  );
  process.exit(2);
}

const TOOLCHAIN = process.env.JS2_RUST_TOOLCHAIN ?? join(import.meta.dirname, "../node_modules/.cache/js2-rust");
const SYSROOT = join(TOOLCHAIN, "sysroot");
const SUPPORT = join(SYSROOT, "lib/rustlib/wasm32-wasip1/lib/libjs2_rust_support.rlib");
/** As rustc's own release builds, with a crate that stops at a panic. */
const OPTIONS = [
  ...["--edition", "2024", "--target", "wasm32-wasip1", "--sysroot", SYSROOT],
  ...["--extern", `force:js2_rust_support=${SUPPORT}`, "-Zunstable-options"],
  ...["-O", "-Zmir-opt-level=3", "-Cpanic=abort"],
  // LLVM would copy small functions into their callers later on.
  ...["-Zinline-mir-threshold=300", "-Zinline-mir-hint-threshold=600", "-Zinline-mir-forwarder-threshold=100"],
];

/** The MIR of the program in `source`, as JSON. */
function mirOf(source: string): string {
  if (!existsSync(join(TOOLCHAIN, "js2-rust-mir")))
    execFileSync(join(import.meta.dirname, "rust-toolchain/build.sh"), [TOOLCHAIN], {
      stdio: "inherit",
    });
  const out = join(mkdtempSync(join(tmpdir(), "js2-rust-")), "program.json");
  const own = execFileSync("rustc", ["--print", "sysroot"], { encoding: "utf8" }).trim();
  const kind = values.library ? ["--crate-type", "lib"] : [];
  execFileSync(join(TOOLCHAIN, "js2-rust-mir"), [out, source, ...OPTIONS, ...kind], {
    stdio: "inherit",
    env: { ...process.env, RUSTC_BOOTSTRAP: "1", LD_LIBRARY_PATH: join(own, "lib") },
  });
  return readFileSync(out, "utf8");
}

let mir: string;
try {
  mir = mirOf(file);
} catch {
  // rustc has said why.
  process.exit(1);
}
try {
  if (values.mir) writeFileSync(values.mir, mir);
  else {
    const binary = compileRust(JSON.parse(mir), file);
    if (values.out) writeFileSync(values.out, binary);
    if (values.native) buildExecutable(binary, values.native);
    if (!values.out && !values.native) {
      const wasi = new WASI({ version: "preview1", args: [basename(file), ...args], preopens: { ".": ".", "/": "/" } });
      const { instance } = await WebAssembly.instantiate(binary as BufferSource, {
        wasi_snapshot_preview1: wasi.wasiImport,
      });
      process.exitCode = wasi.start(instance) as unknown as number;
    }
  }
} catch (error) {
  if (!(error instanceof RustCompileError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
