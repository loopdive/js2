// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
interface Question<K> {
  readonly key: K;
  pending: boolean;
  reader?: Question<K>;
  others?: Set<Question<K>>;
}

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
  // A settled answer retains neither its dependencies nor its readers.
  const answers = new Map<K, boolean | Question<K>>();
  const queue: Question<K>[] = [];
  let answering: Question<K> | undefined;
  function schedule(question: Question<K>) {
    if (question.pending || answers.get(question.key) === true) return;
    question.pending = true;
    queue.push(question);
  }
  function solve() {
    let complete = false;
    try {
      // A question can be scheduled again after it has left the front of the queue.
      for (const next of queue) {
        next.pending = false;
        answering = next;
        if (!answer(next.key)) continue;
        answers.set(next.key, true);
        if (next.reader) schedule(next.reader);
        if (next.others) for (const reader of next.others) schedule(reader);
      }
      complete = true;
    } finally {
      answering = undefined;
      for (const { key } of queue) {
        if (answers.get(key) === true) continue;
        if (complete) answers.set(key, false);
        else answers.delete(key);
      }
      queue.length = 0;
    }
  }
  return (key) => {
    let question = answers.get(key);
    if (typeof question === "boolean") return question;
    if (!question) {
      question = { key, pending: true };
      answers.set(key, question);
      queue.push(question);
    }
    if (answering) {
      // Along a call chain almost every question has only one reader.
      if (!question.reader) question.reader = answering;
      else if (question.reader !== answering) (question.others ??= new Set()).add(answering);
      return false;
    }
    solve();
    return answers.get(key) === true;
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
