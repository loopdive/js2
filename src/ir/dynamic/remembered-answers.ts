// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** `answer`, which is worked out at most once for each subject. */
export function remembered<Subject, Answer>(answer: (subject: Subject) => Answer): (subject: Subject) => Answer {
  const answers = new Map<Subject, Answer>();
  return (subject) => {
    if (!answers.has(subject)) answers.set(subject, answer(subject));
    return answers.get(subject) as Answer;
  };
}
