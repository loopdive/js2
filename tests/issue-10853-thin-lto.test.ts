// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10853: a trained program is linked by LLVM's linker, which puts small functions of one unit into another. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { buildTrainedExecutable } from "../src/native/build-executable.js";
import * as clang from "../src/native/clang.js";
import { assemble } from "./native-helpers.js";

const main = {
  entries: { names: ["value"] },
  text: `double js2_value(double);
    int main(int argc, char **argv) { js2_prepare(argc, argv); printf("%.0f", js2_value(argc)); return 0; }`,
};
/** A loop over a small function, and one that is too long for the training budget. */
const program = () =>
  assemble(`(module
    (memory (export "memory") 1)
    (func $next (param i32) (result i32) (i32.add (i32.mul (local.get 0) (i32.const 3)) (i32.const 1)))
    (func $long (param i32) (result i32) (local.get 0) ${"(call $next) ".repeat(120)})
    (func (export "value") (param f64) (result f64) (local $i i32) (local $x i32)
      (loop $on
        (local.set $x (call $next (local.get $x)))
        (br_if $on (i32.lt_s (local.tee $i (i32.add (local.get $i) (i32.const 1))) (i32.const 1000))))
      (f64.add (local.get 0) (f64.convert_i32_s (call $long (local.get $x))))))`);

const chosen = clang.selectClang(process.env.CC?.trim());

/** The program's answer, and what its last link got. */
async function trained(options: Partial<Parameters<typeof buildTrainedExecutable>[2]> = {}) {
  const folder = mkdtempSync(join(tmpdir(), "js2-10853-"));
  const runner = vi.spyOn(clang, "run");
  onTestFinished(() => {
    runner.mockRestore();
    rmSync(folder, { recursive: true, force: true });
  });
  const output = join(folder, "program" + clang.PROGRAM_SUFFIX);
  const train = (file: string, place: string) => {
    const counts = join(place, "train.profraw");
    execFileSync(file, [], { env: { ...process.env, LLVM_PROFILE_FILE: counts } });
    return [counts];
  };
  await buildTrainedExecutable(await program(), output, { train, maxTrainingBodyBytes: 1200, ...options }, main);
  return { answer: execFileSync(output, { encoding: "utf8" }), link: runner.mock.calls.at(-1)![1] };
}

it("answers the same with units linked as LLVM's own code and as machine code", async () => {
  const flags = clang.acrossUnits(chosen, 2);
  const across = await trained({ jobs: 2 });
  const apart = await trained({ jobs: 2, onProfileObjects: () => {} });
  expect(across.link).toEqual(expect.arrayContaining(flags));
  expect(apart.link.some((flag) => flag.startsWith("-flto"))).toBe(false);
  expect(across.answer).toBe(apart.answer);
}, 90_000);

it("leaves it out where the linker is of another release than clang", () => {
  const version = "clang version 999.0.0";
  expect(clang.acrossUnits({ ...chosen, version }, 2)).toEqual([]);
});
