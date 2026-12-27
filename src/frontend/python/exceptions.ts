// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The exceptions a program can raise: those whose message is the text they are raised with. */
export const EXCEPTIONS: ReadonlySet<string> = new Set(
  "ArithmeticError AssertionError AttributeError Exception IndexError NameError NotImplementedError OverflowError RuntimeError TypeError ValueError ZeroDivisionError".split(
    " ",
  ),
);
