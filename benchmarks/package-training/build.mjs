// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Trusted, self-contained command bundles with two result lines each.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { compileProject } from "../../src/index.ts";
import { buildCommand } from "../../src/native/build-executable.ts";
import { PROGRAM_SUFFIX, profileReader, run, selectClang } from "../../src/native/clang.ts";
import { OPTIMIZER_WARNING, completedRetry } from "../../src/shared/contracts/optimizer-warning.ts";
import { checkAnswer, inputs } from "./inputs.mjs";

const [manifest, destination] = process.argv.slice(2);
assert(manifest && destination, "Expected manifest.json and a fresh destination");
const { original, sample, changes } = inputs(manifest);
const dir = resolve(destination);
mkdirSync(dir);
const tool = selectClang(process.env.CC?.trim());
const raw = join(dir, "counts.profraw");
const file = join(dir, "counts.profdata");

function verify(answer, command, args, env = process.env) {
  const child = spawnSync(command, args, { encoding: "utf8", env, timeout: 120000 });
  if (child.error) throw child.error;
  assert.equal(child.status, 0, child.stderr || child.signal || "Command failed");
  if (command !== process.execPath && child.stderr) throw new Error(child.stderr);
  checkAnswer(child.stdout, answer);
}

function bundle(input, name) {
  const folder = join(dir, name);
  mkdirSync(folder);
  const path = join(folder, "program.js");
  writeFileSync(path, input.bytes);
  verify(input.answer, process.execPath, [path]);
  return { path, folder, answer: input.answer, source: input.sha256 };
}

async function emit({ path, folder, answer, source }, training) {
  const result = await compileProject(path, {
    fileName: path,
    target: "wasi",
    besideLinear: true,
    besideNative: true,
    ir: true,
    skipSemanticDiagnostics: true,
    emitWat: false,
    performanceReport: false,
    optimize: 3,
  });
  for (const target of [result, result.linear, result.native]) {
    assert(target?.success, JSON.stringify(target?.errors));
    for (const { code, message } of target.errors)
      if (code === OPTIMIZER_WARNING && !completedRetry(message)) throw new Error(message);
  }
  const binary = result.linear.binary;
  assert(binary === result.native.binary, "Expected the shared linear output");

  function wasm(name, bytes) {
    const path = join(folder, name + ".wasm");
    writeFileSync(path, bytes);
    verify(answer, process.execPath, ["--no-warnings", join(import.meta.dirname, "../octane/cli-run.mjs"), path]);
    return hash("sha256", bytes);
  }
  async function executable(name, profile) {
    const output = join(folder, name + PROGRAM_SUFFIX);
    const { warnings } = await buildCommand(binary, output, { profile });
    if (warnings) throw new Error(warnings);
    verify(answer, output, [], training ? { ...process.env, LLVM_PROFILE_FILE: raw } : process.env);
    return hash("sha256", readFileSync(output));
  }

  const gc = wasm("gc", result.binary);
  const linear = wasm("linear", binary);
  const plain = training ? undefined : await executable("plain");
  const native = await executable("native", training ? { kind: "generate" } : { kind: "use", file });
  assert.equal(hash("sha256", binary), linear);
  assert.equal(hash("sha256", readFileSync(path)), source);
  return { source, answer, gc, linear, plain, native };
}

const measured = bundle(original, "measured");
const training = await emit(bundle(sample, "training"), true);
const diagnostics = run(profileReader(tool), ["merge", raw, "-o", file], join(dir, "merge.log"));
if (diagnostics) throw new Error(diagnostics);
const final = await emit(measured, false);
const proof = { changes, training, final, profile: hash("sha256", readFileSync(file)), compiler: tool.version };
writeFileSync(join(dir, "verified.json"), JSON.stringify(proof, null, 2));
