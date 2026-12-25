// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9415: an incremental compile reuses the nodes of an earlier program, so no analysis may keep that program's symbols. */
import { expect, it } from "vitest";
import { createIncrementalCompiler } from "../src/test262/test262-prepared-entry.js";

/** Begins like the harness of test262. Whoever misses that `text` is written gives it no place to store into. */
const SHARED = `
function assert(ok, text) {
  if (ok === true) {
    return;
  }
  if (text === undefined) {
    text = "wrong" + assert.format(ok);
  }
  throw new Failure(text);
}
function Failure(text) {
  if (!(this instanceof Failure)) return new Failure(text);
  this.text = text || "";
}
assert.format = function (value) {
  return " " + value;
};
var seen;
try {
  assert(false);
} catch (failure) {
  seen = failure.text;
}
`;

it("compiles further programs that begin with the same text", async () => {
  const compiler = createIncrementalCompiler();
  try {
    for (const program of [1, 2, 3]) {
      const { errors, binary } = await compiler.compile(`${SHARED}assert(seen === "wrong false", "${program}");`, {
        fileName: "test.js",
        allowJs: true,
        skipSemanticDiagnostics: true,
        target: "standalone",
        inferModuleStrictArguments: false,
        scriptGoal: true,
        deferTopLevelInit: true,
      });
      expect(errors.filter(({ severity }) => severity === "error")).toEqual([]);
      const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
      (exports.__module_init as () => void)();
    }
  } finally {
    compiler.dispose();
  }
}, 60_000);
