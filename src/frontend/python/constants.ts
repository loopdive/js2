// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Texts and truth values that the compiler knows. */
import type { PythonBody, PythonValue } from "./body.js";
import { irTypeOf } from "./types.js";

export const textConstant = ({ builder }: PythonBody, text: string): PythonValue => ({
  type: "str",
  id: builder.emitStringConst(text),
  literal: text,
});

export const truthConstant = ({ builder }: PythonBody, value: boolean): PythonValue => ({
  type: "bool",
  id: builder.emitConst({ kind: "bool", value }, irTypeOf("bool")),
});
