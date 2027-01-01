// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10218) What a program has in place of `host.ts` that is compiled without QuickJS: each text throws.
const EvalErrorClass = EvalError;

function answerFor(text: unknown): unknown {
  if (typeof text !== "string") return text;
  throw new EvalErrorClass(
    "js2 compiled this program without QuickJS, so it runs no code from a text made at run time",
  );
}

export function runTexts(kind: string, texts: readonly unknown[]): unknown {
  return answerFor(kind === "%eval%" ? texts[0] : "");
}

export const runInFunction = answerFor;

export function setScriptScope(): void {}
