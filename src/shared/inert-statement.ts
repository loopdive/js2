// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";

/** An empty (§14.4) or a `debugger` statement (§14.16, where no debugger listens): it runs nothing, completes empty. */
export function isInertStatement(statement: ts.Statement): boolean {
  return ts.isEmptyStatement(statement) || ts.isDebuggerStatement(statement);
}
