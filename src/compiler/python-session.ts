// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A Python session (`packages/frontend-python/src/interactive/`) with the compiler for its hot code. */
import { emitBinary } from "../emit/binary.js";
import type { Compile } from "../../packages/frontend-python/src/interactive/compiled/unit.js";
import { PythonSession, type SessionHost } from "../../packages/frontend-python/src/interactive/session.js";
import { connectHosts, openModule } from "../runtime/platform/host-functions.js";
import { compileSourceProgram } from "./source-program.js";

export const compileSessionCode: Compile = (input, hosts) => {
  const module = openModule(compileSourceProgram(input, "<compiled>", "wasmgc"));
  connectHosts(module, hosts);
  return emitBinary(module);
};

export const compilingSession = (host: Omit<SessionHost, "compile">): PythonSession =>
  new PythonSession({ ...host, compile: compileSessionCode });

const WARM_UP = `
words = {}
for _ in range(3):
    for word in ["a", "b"]:
        words[word] = words.get(word, 0) + len(word)
`;

/** The compiler takes longer for its first program than for later ones. So let it compile one before somebody waits. */
export function warmUp(): void {
  compilingSession({ find: () => undefined, print: () => {}, isEager: true }).enter(WARM_UP);
}
