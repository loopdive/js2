// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8579 — what Temporal alone takes from the built-ins. Apart from `shared/intrinsics`: a program that has the clock
// needs one from its host, and most of Intl does not.
export const dateNow = Date.now;
