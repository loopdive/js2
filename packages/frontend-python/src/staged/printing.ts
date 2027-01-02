// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** CPython print argument handling and writes to the selected stream. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { attributeOf } from "./attributes.js";
import type { Call } from "./builtins.js";
import { raise } from "./errors.js";
import { type Evaluator, positional } from "./evaluator.js";
import { isKnownTrue } from "./operators.js";
import { printStream } from "./standard/sys.js";
import { textOf } from "./text.js";
import { isScalar, NONE, type Scalar, str, typeName, type Value } from "./values.js";

function option(key: string, value: Value | undefined, at: Node): Value | undefined {
  if (!value || value.kind === "none") return;
  if (
    value.kind === "str" ||
    (value.kind === "instance" && value.strValue) ||
    (value.kind === "dynamic" && value.type === "str")
  )
    return value;
  return raise("TypeError", `${key} must be None or a string, not ${typeName(value)}`, at);
}

/** Keep the single residual print for values with no Python callbacks. */
function output(run: Evaluator, written: readonly Scalar[], at: Node, sep?: Scalar, end?: Scalar): void {
  const { live, residual } = run;
  if (live) {
    const known = (value: Scalar): string =>
      value.kind === "str" ? value.value : refuse("interactive output needs known text", at);
    live.print(written.map(known).join(sep ? known(sep) : " ") + (end ? known(end) : "\n"));
    return;
  }
  const keywords = [];
  if (sep) keywords.push({ name: "sep", value: residual.of(sep) });
  if (end) keywords.push({ name: "end", value: residual.of(end) });
  const call = residual.make({
    kind: "call",
    callee: residual.name("print"),
    args: written.map((text) => residual.of(text)),
    keywords,
  });
  residual.emit({ kind: "expression", value: call });
}

export const printValues: Call = (run, args, at, keywords) => {
  for (const key of keywords.keys())
    if (key !== "sep" && key !== "end" && key !== "file" && key !== "flush")
      return raise("TypeError", `print() got an unexpected keyword argument '${key}'`, at);
  // Argument Clinic tests flush before resolving stdout. Its truth method
  // can replace the stream, and later conversions must keep that selection.
  const flag = keywords.get("flush");
  const flush = flag && flag.kind !== "dynamic" && isKnownTrue(run, flag, at);
  const file = printStream(run, keywords.get("file"), at);
  if (file?.kind === "none") return NONE;
  if (file && flag?.kind === "dynamic") return refuse("flushing a Python stream needs a known condition", at);
  const sep = option("sep", keywords.get("sep"), at);
  const end = option("end", keywords.get("end"), at);
  if (!file && (!sep || isScalar(sep)) && (!end || isScalar(end)) && (args.length <= 1 || args.every(isScalar))) {
    output(
      run,
      args.map((value) => textOf(run, value, at)),
      at,
      sep,
      end,
    );
    return NONE;
  }
  // PyFile_WriteObject resolves write before each conversion. Preserve
  // earlier writes even if a later __str__ raises or prints recursively.
  const write = (value: Value) => {
    if (file) run.call(attributeOf(run, file, "write", at), positional(textOf(run, value, at)), at);
    else output(run, [textOf(run, value, at)], at, undefined, str(""));
  };
  for (const [index, value] of args.entries()) {
    if (index) write(sep ?? str(" "));
    write(value);
  }
  write(end ?? str("\n"));
  if (file && flush) run.call(attributeOf(run, file, "flush", at), positional(), at);
  return NONE;
};
