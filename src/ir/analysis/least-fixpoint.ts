// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9647) The one solver for questions whose answers rest on each other: what a local holds rests on what is stored
 * into it, which may be read from the same local. An analysis says what one answer follows from; the solver keeps who
 * read what, and asks again where an answer has grown.
 */

/** What an answer can be. All start with `none` and only ever grow, a few times at most, so every question ends. */
export interface Answers<V> {
  /** Before any reason for more is found. */
  readonly none: V;
  /** What is held and what is added to it; `held` itself where that adds nothing. */
  join(held: V, added: V): V;
  /** It cannot grow any more. */
  isLast?(held: V): boolean;
}

/**
 * The least answers to `answer`. A key asked for while another is being answered has the answer found for it so far;
 * when that grows, every key that read it is asked again. So nothing in a cycle holds without a reason that enters it
 * from outside, and no chain of keys, however long, nests a call.
 *
 * `answer` must be monotone: where one key's answer grows, no other's gets smaller. It may be asked several times for a
 * key and must keep nothing it derived from another key's answer, which may not be settled. Questions that rest on each
 * other share one instance; an instance another one's `answer` asks must not ask back.
 */
export function leastAnswers<K, V>({ none, join, isLast }: Answers<V>, answer: (key: K) => V): (key: K) => V {
  const settled = new Map<K, V>();
  // While a key asked from outside is being solved: what is found for the keys met, the keys that read each of them, the
  // keys still to be answered, and the one being answered.
  const found = new Map<K, V>();
  const readers = new Map<K, Set<K>>();
  const pending = new Set<K>();
  let answering: { readonly key: K } | undefined;
  const meet = (key: K): Set<K> => {
    const met = readers.get(key);
    if (met !== undefined) return met;
    const reading = new Set<K>();
    readers.set(key, reading);
    found.set(key, none);
    pending.add(key);
    return reading;
  };
  const solve = (key: K): void => {
    meet(key);
    try {
      for (const next of pending) {
        pending.delete(next);
        answering = { key: next };
        const held = found.get(next)!;
        const grown = join(held, answer(next));
        if (grown === held) continue;
        found.set(next, grown);
        if (isLast?.(grown)) settled.set(next, grown);
        for (const reader of readers.get(next)!) if (!settled.has(reader)) pending.add(reader);
      }
      for (const [met, held] of found) settled.set(met, held);
    } finally {
      answering = undefined;
      found.clear();
      readers.clear();
      pending.clear();
    }
  };
  return (key) => {
    if (settled.has(key)) return settled.get(key)!;
    if (answering !== undefined) {
      meet(key).add(answering.key);
      return found.get(key)!;
    }
    solve(key);
    return settled.get(key)!;
  };
}

const YES_OR_NO: Answers<boolean> = { none: false, join: (held, added) => held || added, isLast: (held) => held };

/** The same for a yes/no question, which is "no" as long as nothing speaks for a "yes". */
export const leastFixpoint = <K>(answer: (key: K) => boolean): ((key: K) => boolean) => leastAnswers(YES_OR_NO, answer);

/** `make`, which runs once per key. */
export function memoized<K, V>(make: (key: K) => V): (key: K) => V {
  const made = new Map<K, V>();
  return (key) => {
    if (!made.has(key)) made.set(key, make(key));
    return made.get(key)!;
  };
}

/** Makes a yes/no question one of a fixpoint's: the answer to `question`, settled once per key. */
export type FixpointQuestions = <K>(question: (key: K) => boolean) => (key: K) => boolean;

/** Several yes/no questions that ask one another: each `question` answers its own keys, all by one fixpoint. */
export function leastFixpointOfQuestions(): FixpointQuestions {
  const solved = leastFixpoint((asked: () => boolean) => asked());
  return <K>(question: (key: K) => boolean) => {
    const asked = memoized((key: K) => () => question(key));
    return (key: K) => solved(asked(key));
  };
}
