// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The least fixpoint of a yes/no question whose answers rest on each other (`a` holds the dynamic value if `b` does,
 * and the other way round). A key met again while it is being answered counts as "no"; an answer that turns "yes"
 * reopens every "no" that rested on it. So a cycle answers "yes" only where a reason enters it from outside.
 *
 * `answer` must be monotone: a "yes" for one key never turns another key's "yes" into a "no". It is asked once per key
 * where the answers form no cycle. Nothing asked is kept if it throws.
 */
export function leastFixpoint<K>(answer: (key: K) => boolean): (key: K) => boolean {
  const answers = new Map<K, boolean>();
  // The keys being answered, innermost last; what they opened; and for each "no", the keys that read it meanwhile.
  const answering: K[] = [];
  const opened: K[] = [];
  const readers = new Map<K, Set<K>>();
  const settle = (key: K): void => {
    answering.push(key);
    try {
      if (!answer(key)) return;
    } finally {
      answering.pop();
    }
    answers.set(key, true);
    const reopened = readers.get(key) ?? [];
    readers.delete(key);
    for (const reader of reopened) if (!answers.get(reader)) settle(reader);
  };
  const open = (key: K): void => {
    const outermost = answering.length === 0;
    answers.set(key, false);
    opened.push(key);
    try {
      settle(key);
    } catch (error) {
      if (outermost) for (const unsettled of opened) answers.delete(unsettled);
      throw error;
    } finally {
      if (outermost) {
        opened.length = 0;
        readers.clear();
      }
    }
  };
  return (key) => {
    if (!answers.has(key)) open(key);
    if (answers.get(key)!) return true;
    const reader = answering.at(-1);
    if (reader !== undefined) readers.set(key, (readers.get(key) ?? new Set()).add(reader));
    return false;
  };
}
