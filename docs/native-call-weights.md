# Use a previous LLVM call graph to select cross-unit imports

Use this optional experiment with the [native build API](../src/native/build-executable.ts)
on macOS. It lets LLVM consider small helpers in other translation units.
Start with a [profile-guided build](cli.md#profile-guided-native-builds)
of a representative workload and retain your optimized Mach-O objects.

Pass `callWeights` alongside `train` and `maxTrainingBodyBytes` to
`buildExecutable` or to `buildTrainedExecutable` with a positive `jobs` count. The shape is an array of
`{ caller: "fn_main.0", callee: "fn_read.0", weight: 150 }`. Symbols
exclude the LLVM @ and platform prefix. Weights come from LLVM's call
graph and estimate relative traffic. They do not prove a type or count
executions. If the body budget does not split the program, the option
has no effect.

## Recover weights for the same module

If you already have the optimized object files, use the final command below.
Otherwise, reconstruct them from the LLVM sources and raw profile.
Save the generated program LLVM files and returned raw profiles inside
the training callback before its temporary directory is removed. Use
the same LLVM toolchain and target flags as the baseline. For example,
to recover call weights from the fourth and fifth numbered units on
Apple Silicon, run these commands from the repository root with the
saved files under `.tmp/profile`.

```sh
tool=/opt/homebrew/opt/llvm/bin
dir=.tmp/profile
"$tool/llvm-profdata" merge -o "$dir/prior.profdata" "$dir"/*.profraw
for unit in program-4 program-5; do
  "$tool/clang" -O3 -mcpu=native -fprofile-use="$dir/prior.profdata" \
    -Werror=profile-instr-out-of-date -Werror=profile-instr-unprofiled \
    -c "$dir/$unit.ll" -o "$dir/$unit.o" || exit 1
done
node scripts/native-call-weights.mjs "$tool/llvm-readobj" \
  "$dir/program-4.o" "$dir/program-5.o" > "$dir/edges.json"
```

The reader writes an array to standard output and reports object hashes
on standard error. It rejects duplicate objects and empty profiles.
Choose the relevant units for your program and load the JSON as
`callWeights` before the next build. Retrain the new executable from
scratch because the extra definitions can change LLVM's control flow.

Compare a build without weights and one with weights on the same held-out
input. Check the output of each executable. Report runtime, native file size,
build time and peak memory separately. The import budgets limit LLVM text,
so measure the final machine code too.
