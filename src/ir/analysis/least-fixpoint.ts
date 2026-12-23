// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The least fixpoint of a yes/no question whose answers rest on each other (`a` holds the dynamic value if `b` does,
 * and the other way round). A key asked for while another is being answered counts as "no" until it is answered itself;
 * a "yes" then asks every key again that read it as "no". So a cycle answers "yes" only where a reason enters it from
 * outside, and no chain of keys, however long, nests a call.
 *
 * `answer` must be monotone: a "yes" for one key never turns another key's "yes" into a "no". It may be asked several
 * times for a key and must keep nothing it derived from another key's answer, which may not be settled. Questions that
 * rest on each other share one instance; an instance another one's `answer` asks must not ask back.
 */
export function leastFixpoint<K>(answer: (key: K) => boolean): (key: K) => boolean {
  const settled = new Map<K, boolean>();
  // While a key asked from outside is being solved: the keys met, each with the keys that read it as "no", the keys
  // still to be answered, and the one being answered.
  const readers = new Map<K, Set<K>>();
  const pending = new Set<K>();
  let answering: { readonly key: K } | undefined;
  const meet = (key: K): Set<K> => {
    const met = readers.get(key);
    if (met !== undefined) return met;
    const reading = new Set<K>();
    readers.set(key, reading);
    pending.add(key);
    return reading;
  };
  const solve = (key: K): void => {
    meet(key);
    try {
      for (const next of pending) {
        pending.delete(next);
        answering = { key: next };
        if (!answer(next)) continue;
        settled.set(next, true);
        for (const reader of meet(next)) if (!settled.has(reader)) pending.add(reader);
      }
      for (const met of readers.keys()) if (!settled.has(met)) settled.set(met, false);
    } finally {
      answering = undefined;
      readers.clear();
      pending.clear();
    }
  };
  return (key) => {
    const known = settled.get(key);
    if (known !== undefined) return known;
    if (answering !== undefined) {
      meet(key).add(answering.key);
      return false;
    }
    solve(key);
    return settled.get(key)!;
  };
}

/** Makes a yes/no question one of a fixpoint's: the answer to `question`, settled once per key. */
export type FixpointQuestions = <K>(question: (key: K) => boolean) => (key: K) => boolean;

/** Several yes/no questions that ask one another: each `question` answers its own keys, all by one fixpoint. */
export function leastFixpointOfQuestions(): FixpointQuestions {
  const solved = leastFixpoint((asked: () => boolean) => asked());
  return <K>(question: (key: K) => boolean) => {
    const asked = new Map<K, () => boolean>();
    return (key: K): boolean => {
      if (!asked.has(key)) asked.set(key, () => question(key));
      return solved(asked.get(key)!);
    };
  };
}
