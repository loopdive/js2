// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7839) The front end's for-of over a dynamic value on the Prepared lane (`from-ast.ts`), expanded by the Prepared
 * legalization (`dynamic-for-of.ts`): GetIterator's precondition for a realm array, and LengthOfArrayLike.
 * (#8109) In a program that may iterate by the protocol, the iteration's steps (`dynamic-iterator-record.ts`):
 * GetIterator, IteratorStepValue and its value, and IteratorClose of a normal and of a throw completion; (#8139) and the
 * step of a `yield*`, which calls the iterator's `next`, `throw` or `return` with what the generator received.
 */
export const IR_DYN_FOR_OF_ARRAY = "__ir_dyn_for_of_array";
export const IR_DYN_LENGTH_OF_ARRAY_LIKE = "__ir_dyn_length_of_array_like";
export const IR_DYN_ITERATOR_OPEN = "__ir_dyn_iterator_open";
/** (#10084) Not the front end's: an open that need not make an array of one element (`single-value-iterations.ts`). */
export const IR_DYN_ITERATOR_OPEN_SINGLE = "__ir_dyn_iterator_open_single";
export const IR_DYN_ITERATOR_STEP = "__ir_dyn_iterator_step";
export const IR_DYN_ITERATOR_VALUE = "__ir_dyn_iterator_value";
export const IR_DYN_ITERATOR_CLOSE = "__ir_dyn_iterator_close";
export const IR_DYN_ITERATOR_CLOSE_THROW = "__ir_dyn_iterator_close_throw";
export const IR_DYN_ITERATOR_DELEGATE = "__ir_dyn_iterator_delegate";
