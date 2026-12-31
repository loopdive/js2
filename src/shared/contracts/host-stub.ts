// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A function of a program that stands for one of its host until the module is finished. */
export interface HostStub {
  /** The name of the function in the module, and that of the host's with the module that it is imported from. */
  readonly name: string;
  readonly host: string;
  readonly from: string;
}
