// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Bind compile() independently of eval/exec. Only the future flags survive in a code object. */
import { refuse } from "../diagnostics.js";
import { FUTURE_MASK, NESTED } from "../future.js";
import type { Call } from "./builtins.js";
import { compileSource } from "./dynamic-source.js";
import { raise } from "./errors.js";
import { indexOf, ssize } from "./indices.js";
import { isKnownTrue } from "./operators.js";
import { takes } from "./signatures.js";
import { decodeSource } from "./source-decoding.js";
import { syntaxTree } from "./standard/ast.js";
import { typeName } from "./values.js";

const ONLY_AST = 0x400;
const COMPILE_MASK = 0xf600;
const parameters = ["source", "filename", "mode", "flags", "dont_inherit", "optimize"];
export const compileBuiltin = takes<Call>(
  [0, parameters.length],
  (run, args, at, keywords) => {
    const [text, file, mode, flags, isolated, optimize] = parameters.map((key, i) => {
      if (args[i] && keywords.has(key))
        return raise("TypeError", `argument for compile() given by name ('${key}') and position (${i + 1})`, at);
      const value = args[i] ?? keywords.get(key);
      if (!value && i < 3) return raise("TypeError", `compile() missing required argument '${key}' (pos ${i + 1})`, at);
      return value;
    });
    if ((text?.kind !== "str" && text?.kind !== "bytes") || file?.kind !== "str" || mode?.kind !== "str")
      return refuse("compile requires known source, filename and mode strings", at);
    if ([keywords.get("_feature_version"), optimize].some((v) => v && (v.kind !== "int" || v.value !== -1)))
      return refuse("compile requires the default feature version and optimization", at);
    let bits = 0;
    if (flags) {
      const n = indexOf(run, flags, at);
      const overflow = "Python int too large to convert to C int";
      if (n.kind === "wide") return raise("OverflowError", overflow, at);
      if (n.kind === "dynamic") return refuse("compile requires known flags", at);
      if (n.kind !== "int" && n.kind !== "bool")
        return raise("TypeError", `'${typeName(n)}' object cannot be interpreted as an integer`, at);
      bits = ssize(Number(n.value), at, overflow);
      if (bits & ~(FUTURE_MASK | NESTED | COMPILE_MASK))
        return raise("ValueError", "compile(): unrecognised flags", at);
      if (bits & (COMPILE_MASK & ~ONLY_AST))
        return refuse("compile options beyond future flags and PyCF_ONLY_AST are not supported", at);
    }
    const inherited = isolated && isKnownTrue(run, isolated, at) ? 0 : (run.frames.at(-1)?.module.futureFlags ?? 0);
    const features = inherited | (bits & FUTURE_MASK);
    const source = text.kind === "bytes" ? decodeSource(run, text.value, at) : text.value;
    return bits & ONLY_AST
      ? syntaxTree(run, source, file.value, mode.value, at, features)
      : compileSource(run, source, file.value, mode.value, at, features);
  },
  ...parameters,
  "_feature_version",
);
