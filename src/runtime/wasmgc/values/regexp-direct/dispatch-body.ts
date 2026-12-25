// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle, TypeHandle } from "../../../../wasm/model/instructions.js";
import { REGEX_DIRECT_MARKER } from "../../../contracts/regexp-bytecode.js";
import {
  block,
  c,
  call,
  eq,
  get,
  if_,
  resolveLabels,
  ret,
  set,
  sub,
  tee,
  type X,
} from "../regexp-pattern-compiler/dsl.js";
import { REGEXP_RUN_BUDGET_EXHAUSTED, type RegExpVmBody } from "../regexp-vm-bodies.js";

/** The parameters of `__regex_search`: the program, its classes, the slots, and those a direct matcher takes. */
const PROGRAM = 0;
const PASSED = [3, 4, 5, 6, 7, 8];
const PARAMETERS = [PROGRAM, 1, 2, ...PASSED];
/** The first of its locals, free ahead of the scan. */
const RESULT = 9;
/** The marker and the matcher's number, ahead of the program itself where the linear search may need it. */
const NAME_WORDS = 2;

export interface DirectMatcher {
  readonly number: number;
  readonly search: FuncHandle;
  /** Whether it answers {@link REGEXP_RUN_BUDGET_EXHAUSTED} where it ran out of steps, instead of throwing. */
  readonly mayGiveUp: boolean;
}

/**
 * (#8988) The head of `__regex_search`: a program that names a direct matcher answers what that function does, or what
 * `resume` ({@link buildLinearResumeBody}) does where it gives up.
 */
export function buildDirectMatcherDispatch(
  words: TypeHandle,
  matchers: readonly DirectMatcher[],
  resume: FuncHandle | undefined,
): X {
  const word = (index: number): X => [...get(PROGRAM), ...c(index), { op: "sequence.get", type: words }];
  const numbers = matchers.map(({ number }) => number);
  const targets = Array.from({ length: Math.max(...numbers) + 1 }, (_, number) => Math.max(numbers.indexOf(number), 0));
  let table: X = [...word(1), { op: "br_table", targets, defaultDepth: 0 }];
  for (const { number, search, mayGiveUp } of matchers) {
    const answer = call(search, ...PASSED.map(get));
    const goOn =
      mayGiveUp && resume !== undefined
        ? [
            ...if_(eq(tee(RESULT, answer), c(REGEXP_RUN_BUDGET_EXHAUSTED)), ret(call(resume, ...PARAMETERS.map(get)))),
            ...ret(get(RESULT)),
          ]
        : ret(answer);
    table = [...block(`matcher${number}`, table), ...goOn];
  }
  return resolveLabels(if_(eq(word(0), c(REGEX_DIRECT_MARKER)), table));
}

/** `__regex_search` from the start by the linear search `search`, over the program behind the matcher's name. */
export function buildLinearResumeBody(words: TypeHandle, search: FuncHandle): RegExpVmBody {
  const program = PARAMETERS.length;
  const length = sub([...get(PROGRAM), { op: "sequence.length" }], c(NAME_WORDS));
  const held: X = [...get(program), { op: "object.non_null" }];
  return {
    locals: [{ name: "program", type: { kind: "ref_null", typeIdx: words } }],
    body: [
      ...set(program, length, [{ op: "sequence.new_default", type: words }]),
      ...held,
      ...c(0),
      ...get(PROGRAM),
      ...c(NAME_WORDS),
      ...length,
      { op: "sequence.copy", to: words, from: words },
      ...call(search, held, ...PARAMETERS.slice(1).map(get)),
    ],
  };
}
