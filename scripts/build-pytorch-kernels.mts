// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Compiles PyTorch's own kernels in C++ (`scripts/pytorch-kernels/`) for the CPU, for programs with `torch`.
 *
 *   pnpm run build:pytorch-kernels <PyTorch's source> <XNNPACK's source> [clang's version]
 *
 * It needs clang with WASI's C and C++ libraries, from Ubuntu 24.04: clang-20 lld-20 wasi-libc libc++-20-dev-wasm32
 * libc++abi-20-dev-wasm32 libclang-rt-20-dev-wasm32 libsimde-dev. The sources are the `.orig.tar.xz` that
 * `apt-get source --download-only pytorch xnnpack` gets on Ubuntu 26.04. PyTorch makes some of its headers with Python 3,
 * `pyyaml` and `typing_extensions`. With PyTorch in /tmp/et/src, which its messages name, the bytes are always the same.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { format, resolveConfig } from "prettier";

import { type ParsedObject, parseObject } from "../src/link/reader.js";
import { Reached } from "./compiled-functions.mjs";

const KERNELS = ["multiply", "softmax", "gelu", "gelu_tanh", "layer_norm"];
const RANDOM = ["seed", "uniform", "uniform_double", "random_integers", "normal"];
const FUNCTIONS = [...KERNELS, ...RANDOM];
const SOURCES = fileURLToPath(new URL("pytorch-kernels", import.meta.url));
const OUTPUT = fileURLToPath(
  new URL("../packages/frontend-python/src/staged/torch/generated/pytorch-kernels.ts", import.meta.url),
);

const [source, xnnpack, version = "20"] = process.argv.slice(2);
if (!source || !xnnpack)
  throw new Error("usage: build-pytorch-kernels.mts <PyTorch's source> <XNNPACK's source> [clang's version]");
const run = (command: string, args: readonly string[], env = {}): string =>
  execFileSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, ...env },
  });

/** The headers that PyTorch's own build makes. */
function makeHeaders(directory: string): void {
  const at = (...path: string[]) => join(source!, ...path);
  const generator = ["-m", "torchgen.gen", "--source-path", at("aten/src/ATen"), "--per-operator-headers"];
  run("python3", [...generator, "--install_dir", join(directory, "ATen")], { PYTHONPATH: source });
  const config = readFileSync(at("aten/src/ATen/Config.h.in"), "utf8");
  writeFileSync(join(directory, "ATen/Config.h"), config.replace(/@\w+@/g, "0"));
  symlinkSync("/usr/include/simde", join(directory, "simde"));
  // XNNPACK's headers only name its type.
  writeFileSync(join(directory, "pthreadpool.h"), "typedef struct pthreadpool* pthreadpool_t;\n");
  const macros = "torch/headeronly/macros";
  mkdirSync(join(directory, macros), { recursive: true });
  const cmake = readFileSync(at(macros, "cmake_macros.h.in"), "utf8");
  writeFileSync(join(directory, macros, "cmake_macros.h"), cmake.replace(/^#cmakedefine .*$/gm, ""));
}

/** All sources and what they use of the libraries, in one relocatable object. */
function compile(directory: string): ParsedObject {
  const target = "--target=wasm32-wasi";
  const clang = `clang-${version}`;
  const forAll = [target, "-O2", "-msimd128", "-ffunction-sections", "-fdata-sections", "-w"];
  const included = (...paths: readonly string[]) => [directory, ...paths].map((path) => `-I${path}`);
  const flags: Readonly<Record<string, readonly string[]>> = {
    ".c": ["-DNDEBUG", ...included(join(xnnpack!, "src"), join(xnnpack!, "include"))],
    ".cpp": [
      ...["-std=c++20", "-fignore-exceptions", "-include", join(SOURCES, "for-wasm.h")],
      ...["CPU_CAPABILITY=DEFAULT", "CPU_CAPABILITY_DEFAULT", "AT_PER_OPERATOR_HEADERS", "STRIP_ERROR_MESSAGES"].map(
        (name) => `-D${name}`,
      ),
      ...["SIGNAL", "MMAN", "PROCESS_CLOCKS"].map((name) => `-D_WASI_EMULATED_${name}`),
      ...included(join(source!, "aten/src"), source!),
    ],
  };
  const objects = readdirSync(SOURCES)
    .filter((name) => extname(name) in flags)
    .map((name) => {
      const object = join(directory, `${name}.o`);
      run(clang, [...forAll, ...flags[extname(name)]!, "-c", join(SOURCES, name), "-o", object]);
      return object;
    });
  const whole = join(directory, "kernels.o");
  const [arithmetic, library] = ["-print-libgcc-file-name", "-print-file-name=libc.a"].map((question) =>
    run(clang, [target, question]).trim(),
  );
  run(`wasm-ld-${version}`, ["-r", "--strip-debug", ...objects, library!, arithmetic!, "-o", whole]);
  return parseObject("kernels", readFileSync(whole));
}

const directory = mkdtempSync(join(tmpdir(), "pytorch-kernels-"));
try {
  makeHeaders(directory);
  const reached = new Reached(compile(directory));
  for (const name of FUNCTIONS) reached.function(name);
  const release = readFileSync(join(source, "version.txt"), "utf8").trim().replace(/a0$/, "");
  const text = `// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Compiled from unchanged files of PyTorch ${release} and XNNPACK (BSD licences), with functions of WASI's C library (MIT licence),
// see THIRD_PARTY_NOTICES.md.
// Written by scripts/build-pytorch-kernels.mts. Do not edit.
import type { CompiledFunctions } from "../../../../../shared/contracts/compiled-functions.js";

export const PYTORCH_KERNELS: CompiledFunctions = ${JSON.stringify({ functions: reached.functions, data: reached.data })};\n`;
  writeFileSync(OUTPUT, await format(text, { ...(await resolveConfig(OUTPUT)), filepath: OUTPUT }));
} finally {
  rmSync(directory, { recursive: true });
}
