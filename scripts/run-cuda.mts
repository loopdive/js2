// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Compile a CUDA program for WebGPU: `pnpm run cuda <file.cu> --out <folder> [-D NAME=value] [-I <folder>]`.
 * The folder then holds all that running it takes. With `--llvm <file.json>` it stops at what `src/frontend/cuda/` reads. Needs clang and opt of LLVM 18 and the 32-bit headers of a C++
 * library (Ubuntu: `clang-18 llvm-18 g++-multilib`), but neither NVIDIA's compiler nor its headers.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { compileCuda } from "../src/compiler/cuda-program.js";
import type { CudaSource } from "../src/frontend/cuda/program.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    define: { type: "string", short: "D", multiple: true, default: [] },
    include: { type: "string", short: "I", multiple: true, default: [] },
    out: { type: "string" },
    llvm: { type: "string" },
  },
});
const [file] = positionals;
if (!file || (!values.out && !values.llvm)) {
  console.error("usage: run-cuda.mts <file.cu> (--out <folder> | --llvm <file.json>) [-D NAME=value] [-I <folder>]");
  process.exit(2);
}

const LLVM = process.env.LLVM_BIN ?? "/usr/lib/llvm-18/bin";
const OPTIONS = [
  // Addresses have 32 bits in WebAssembly, and here on the GPU as well.
  ...["-m32", "-std=c++17", "-x", "cuda", "--cuda-gpu-arch=sm_80", "-D__CUDA_ARCH__=800", "-nogpulib", "-nogpuinc"],
  ...["-O2", "-ffp-contract=off", "-fno-exceptions", "-fno-rtti", "-S", "-emit-llvm", "-w"],
  // With it, the program contains the parts of the C++ library that it uses.
  "-D_GLIBCXX_ASSERTIONS",
  `-I${join(import.meta.dirname, "cuda-toolchain/include")}`,
  ...values.define.map((given) => `-D${given}`),
  ...values.include.map((folder) => `-I${folder}`),
];

/** What clang makes of the program for the main processor and for the GPU. */
function translate(source: string): { main: string; device: string } {
  const folder = mkdtempSync(join(tmpdir(), "js2-cuda-"));
  const run = (tool: string, args: readonly string[]): string => {
    const out = join(folder, "out.ll");
    execFileSync(join(LLVM, tool), [...args, "-o", out], { stdio: "inherit" });
    return readFileSync(out, "utf8");
  };
  try {
    const main = run("clang++", [...OPTIONS, "--cuda-host-only", source]);
    // Each kernel becomes one function, without calls of others.
    const inlined = run("clang++", [...OPTIONS, "--cuda-device-only", "-mllvm", "-inline-threshold=100000", source]);
    const raw = join(folder, "device.ll");
    writeFileSync(raw, inlined);
    const device = run("opt", ["-S", "-passes=function(infer-address-spaces,instcombine,simplifycfg)", raw]);
    return { main, device };
  } finally {
    rmSync(folder, { recursive: true });
  }
}

/** The compiled program and what runs it, in a folder of their own. */
function writeProgram(source: CudaSource, folder: string): void {
  const { binary, kernels } = compileCuda(source);
  mkdirSync(folder, { recursive: true });
  cpSync(join(import.meta.dirname, "webgpu"), folder, { recursive: true });
  writeFileSync(join(folder, "program.wasm"), binary);
  writeFileSync(join(folder, "kernels.json"), JSON.stringify(kernels));
  console.log(`${kernels.length} kernels. Next: (cd ${folder} && npm install) && node ${join(folder, "run.mjs")}`);
}

const source: CudaSource = { name: file, ...translate(file) };
if (values.llvm) writeFileSync(values.llvm, JSON.stringify(source));
if (values.out) writeProgram(source, values.out);
