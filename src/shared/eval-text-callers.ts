// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ts } from "../ts-api.js";

const callersOfTexts = new WeakMap<ts.SourceFile, ts.CallExpression>();

/** Lets what the code around the direct eval `caller` allows hold in `text`, the file of its text. */
export function placeTextAt(text: ts.SourceFile, caller: ts.CallExpression): void {
  callersOfTexts.set(text, caller);
}

/** The direct eval whose text the file `text` is. */
export const callerOfText = (text: ts.SourceFile): ts.CallExpression | undefined => callersOfTexts.get(text);
