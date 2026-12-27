// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What browsers have and this TypeScript's declarations of them lack. */
declare namespace WebAssembly {
  class Tag {
    constructor(type: { parameters: readonly string[] });
  }
  class Exception {
    is(tag: Tag): boolean;
    getArg(tag: Tag, index: number): unknown;
  }
}
