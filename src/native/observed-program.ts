// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9904) A module without imports, run as a native program for what it does. The program tells it step by step, and the
// answer has the exports of the module that a host asks for that, so the host judges both in the same way. The program is
// built without LLVM's optimizer: that takes most of the time of a build.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { THROWN_VALUE_EXPORTS } from "../shared/contracts/thrown-value-abi.js";
import { linkFlags, runClang } from "./build-executable.js";
import { findClang, madeFor } from "./clang.js";
import { moduleToLlvm } from "./module-to-llvm.js";
import { calledByMain, OBSERVED_MAIN_C } from "./observed-program-c.js";
import { RUNTIME_C } from "./runtime-c.js";
import { WASI_RUNTIME_C } from "./wasi-c.js";

/** A value that left the module, and what it is by `THROWN_SLOT`: empty where the module cannot tell. */
type Thrown = { readonly value: string; readonly texts: readonly (string | null)[] };
type Step =
  | { readonly step: "start" | "jobs"; readonly thrown: Thrown | null }
  | { readonly step: "printed"; readonly text: string };

export type ObservedExports = Readonly<Record<string, unknown>>;

const MOST_OUTPUT = 512 * 1024 * 1024;
let compiler: string | undefined;

/** The part that is the same for every program, compiled once for each version of it. */
function runtimeObject(clang: string): string {
  const text = [RUNTIME_C, WASI_RUNTIME_C, OBSERVED_MAIN_C].join("\n");
  const folder = join(tmpdir(), "js2-observed-runtime");
  const object = join(folder, `${createHash("sha256").update(clang).update(text).digest("hex").slice(0, 16)}.o`);
  if (existsSync(object)) return object;
  mkdirSync(folder, { recursive: true });
  const own = mkdtempSync(join(folder, "build-"));
  try {
    writeFileSync(join(own, "runtime.c"), text);
    runClang(clang, ["-O1", "-c", join(own, "runtime.c"), "-o", join(own, "runtime.o")]);
    renameSync(join(own, "runtime.o"), object);
  } finally {
    rmSync(own, { recursive: true, force: true });
  }
  return object;
}

/** Builds `binary` in `folder` and runs it. */
function steps(binary: Uint8Array, names: string[], folder: string): { steps: Step[]; stopped?: string } {
  compiler ??= findClang(process.env.CC?.trim());
  const [text, program] = [join(folder, "program.ll"), join(folder, "program")];
  writeFileSync(text, moduleToLlvm(binary, { names, thrown: THROWN_VALUE_EXPORTS.tag }, madeFor(compiler)));
  runClang(compiler, ["-O0", text, runtimeObject(compiler), "-o", program, ...linkFlags(compiler)]);
  const run = spawnSync(program, { encoding: "utf8", maxBuffer: MOST_OUTPUT });
  if (run.error) throw run.error;
  const told = run.stdout.split("\n").filter((line) => line.endsWith("}"));
  const stopped =
    run.status === 0 ? undefined : (/^js2: the program stopped: (.*)$/m.exec(run.stderr)?.[1] ?? run.signal);
  return { steps: told.map((line) => JSON.parse(line) as Step), ...(stopped ? { stopped } : {}) };
}

/** The exports by which a host starts the module of `binary` and reads what came of it. */
export function runObserved(binary: Uint8Array): ObservedExports {
  const exported = WebAssembly.Module.exports(new WebAssembly.Module(binary as BufferSource));
  const functions = exported.flatMap(({ name, kind }) => (kind === "function" && calledByMain(name) ? [name] : []));
  const folder = mkdtempSync(join(tmpdir(), "js2-observed-"));
  try {
    const { steps: told, stopped } = steps(binary, functions, folder);
    const all = replayed(told, stopped);
    return Object.fromEntries(exported.flatMap(({ name }) => (name in all ? [[name, all[name]]] : [])));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function replayed(told: readonly Step[], stopped: string | undefined): ObservedExports {
  const tag = new WebAssembly.Tag({ parameters: ["i64"] });
  let texts: Thrown["texts"] = [];
  let shown = "";
  const show = (text: string | null | undefined): number => {
    shown = text ?? "";
    return typeof text === "string" ? text.length : -1;
  };
  const replay = (name: Step["step"]) => () => {
    const step = told.find((one) => one.step === name);
    if (!step) throw new WebAssembly.RuntimeError(stopped ?? "the native program ended early");
    if (step.step === "printed" || step.thrown === null) return;
    texts = step.thrown.texts;
    throw new WebAssembly.Exception(tag, [BigInt.asIntN(64, BigInt(step.thrown.value))]);
  };
  const unit = (index: number): number => shown.charCodeAt(index);
  return {
    __module_init: replay("start"),
    __drain_microtasks: replay("jobs"),
    [THROWN_VALUE_EXPORTS.tag]: tag,
    [THROWN_VALUE_EXPORTS.kind]: (_value: bigint, slot: number) => show(texts[slot]),
    [THROWN_VALUE_EXPORTS.unit]: unit,
    __stdout_prepare: () => {
      const printed = told.find((one) => one.step === "printed");
      return show(printed?.step === "printed" ? printed.text : "");
    },
    __stdout_char: unit,
  };
}
