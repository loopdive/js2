// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ITERATOR_PROTOTYPE_ACCESSORS, iteratorAccessorId } from "../../shared/contracts/iterator-members.js";
import { ERROR_STACK_GETTER_ID, ERROR_STACK_SETTER_ID } from "./realm-error-family.js";

/**
 * (#8686) The accessor functions whose algorithms only the program can run, by half: a [[Get]] or [[Set]] of the realm
 * calls one through the program's dispatcher, whose built-in caller answers it.
 */
export const PROGRAM_ACCESSOR_HALVES: Readonly<Record<string, "get" | "set">> = {
  [ERROR_STACK_GETTER_ID]: "get",
  [ERROR_STACK_SETTER_ID]: "set",
  // (#9249) The getters of %IteratorPrototype% are native.
  ...Object.fromEntries(
    ITERATOR_PROTOTYPE_ACCESSORS.map(([name]) => [iteratorAccessorId("set", name), "set" as const]),
  ),
};
