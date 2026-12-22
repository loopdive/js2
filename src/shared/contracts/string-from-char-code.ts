// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { realmMethodId } from "./realm-method.js";

/** The static method shares one identity across fixed and variadic calls and the realm catalog. */
export const STRING_FROM_CHAR_CODE = "fromCharCode" as const;
export const STRING_FROM_CHAR_CODE_ID = realmMethodId("String", STRING_FROM_CHAR_CODE);
