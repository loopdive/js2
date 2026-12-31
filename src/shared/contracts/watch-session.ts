// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) The CLI owns its IR, including source sites. Give each layer the same lifetime
// for its own previous answers, without sharing any data between layers or watch sessions.

import { preparedValidationEnabled } from "./prepared-validation.js";

let current: object | undefined;

export function watchFunctions(enabled: boolean): void {
  current = enabled ? {} : undefined;
}

/** Intermediate checks must run on this build's own data. */
export function watchSession(): object | undefined {
  return preparedValidationEnabled() ? undefined : current;
}
