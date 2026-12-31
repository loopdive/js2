// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * `answer`, computed once for each body (#10183). The bodies of a compiled library are the same objects in every program
 * on it, and nobody writes to a body that is finished: a pass that changes one makes a new array.
 */
export function rememberedByCode<Code extends object, Answer extends NonNullable<unknown>>(
  answer: (code: Code) => Answer,
): (code: Code) => Answer {
  const answers = new WeakMap<Code, Answer>();
  return (code) => {
    let known = answers.get(code);
    if (known === undefined) answers.set(code, (known = answer(code)));
    return known;
  };
}
