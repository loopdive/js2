// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle, TypeHandle } from "../../../../wasm/model/instructions.js";
import { REGEX_DIRECT_MARKER } from "../../../contracts/regexp-bytecode.js";
import { block, c, eq, get, if_, resolveLabels, ret, type X } from "../regexp-pattern-compiler/dsl.js";

/** The parameters of `__regex_search`: the program, and those a direct matcher takes, in its order. */
const PROGRAM = 0;
const PASSED = [3, 4, 5, 6, 7, 8];

/** (#8988) The head of `__regex_search`: a program that names a direct matcher answers what that function does. */
export function buildDirectMatcherDispatch(words: TypeHandle, matchers: ReadonlyMap<number, FuncHandle>): X {
  const word = (index: number): X => [...get(PROGRAM), ...c(index), { op: "sequence.get", type: words }];
  const numbers = [...matchers.keys()];
  const targets = Array.from({ length: Math.max(...numbers) + 1 }, (_, number) => Math.max(numbers.indexOf(number), 0));
  let table: X = [...word(1), { op: "br_table", targets, defaultDepth: 0 }];
  for (const [number, funcIdx] of matchers)
    table = [...block(`matcher${number}`, table), ...ret(PASSED.flatMap(get), [{ op: "call", funcIdx }])];
  return resolveLabels(if_(eq(word(0), c(REGEX_DIRECT_MARKER)), table));
}
