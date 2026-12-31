// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { type ClangTool, NativeBuildError, PROGRAM_SUFFIX, profileReader, run } from "./clang.js";

export type NativeProfile = { readonly kind: "generate" } | { readonly kind: "use"; readonly file: string };
export type Train = (program: string, directory: string) => readonly string[];

/** Catch aliases, including hard links and case-insensitive paths, before publishing any output. */
export function profileConflict(
  profile: NativeProfile | undefined,
  outputs: readonly string[],
  optimize = true,
): string | undefined {
  if (profile && !optimize) return "native profiling requires an optimized build";
  if (profile?.kind !== "use") return;
  const path = resolve(profile.file);
  const input = statSync(path, { bigint: true, throwIfNoEntry: false });
  for (const output of outputs) {
    const target = statSync(output, { bigint: true, throwIfNoEntry: false });
    if (path === resolve(output) || (input && target && target.dev === input.dev && target.ino === input.ino))
      return `${output} would overwrite its LLVM profile`;
  }
  if (!input?.isFile()) return `expected a merged LLVM profile at ${path}`;
}

const generate = ["-fprofile-generate", "-DJS2_COUNTS"];
const use = (file: string) => `-fprofile-use=${resolve(file)}`;

/** Serial and parallel builds train once and reject mismatches in exactly the same way. */
export function trainingStages(tool: Pick<ClangTool, "compiler" | "version">, folder: string) {
  const program = join(folder, "training" + PROGRAM_SUFFIX);
  return {
    program,
    generate,
    /** The flags of the last pass, from what the run of `program` has counted. */
    collect(profiles: readonly string[]) {
      if (!profiles.length) throw new NativeBuildError("no training profiles");
      const merged = join(folder, "training.profdata");
      run(profileReader(tool), ["merge", "-o", merged, ...profiles]);
      return [
        use(merged),
        "-Werror=backend-plugin",
        "-Werror=profile-instr-out-of-date",
        "-Werror=profile-instr-unprofiled",
      ];
    },
  };
}

/** Manual builds stop after one stage. Only an explicit training callback can run the program. */
export function linkWithProfile(
  tool: Pick<ClangTool, "compiler" | "version">,
  folder: string,
  output: string,
  train: Train | undefined,
  profile: NativeProfile | undefined,
  build: (program: string, flags: string[], log?: string) => string | undefined,
) {
  if (train) {
    const stage = trainingStages(tool, folder);
    build(stage.program, stage.generate);
    return build(output, stage.collect(train(stage.program, folder)));
  }
  if (!profile) return build(output, []);
  // Separate invocations have different temporary directories. Match local functions by module basename.
  const stable = ["-mllvm", "-static-func-full-module-prefix=false"];
  return profile.kind === "generate"
    ? build(output, [...stable, ...generate])
    : build(output, [...stable, "-Wno-override-module", use(profile.file)], join(folder, "clang.log"));
}
