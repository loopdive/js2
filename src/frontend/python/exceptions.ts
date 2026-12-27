// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Nothing can catch an exception yet, so each one ends the program, and the last thing in its output is the text of what
 * was raised, then this mark and the length of the text.
 */
export const RAISED_MARK = "\0";

/** The exceptions a program can raise: those whose message is the text they are raised with. */
export const EXCEPTIONS: ReadonlySet<string> = new Set(
  "ArithmeticError AssertionError AttributeError Exception IndexError NameError NotImplementedError OverflowError RuntimeError TypeError ValueError ZeroDivisionError".split(
    " ",
  ),
);
