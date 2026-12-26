// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How a program sends its errors to the page and gets the page's, in JavaScript that is part of `page-library.ts`. */
import { KEPT_ERRORS, TAG } from "../shared/contracts/page-abi.js";

/** `ofClass`: what else a new error needs that the page sent. `runtime/page-errors.ts` does the same for the page. */
export const errorsOf = (ofClass: string): string => `
const errorClasses = { TypeError, RangeError, SyntaxError };
/** The last errors that crossed, and their numbers. */
const keptErrors = [];
const errorNumbers = [];
let errorCount = 0;

function keepError(error, number) {
  keptErrors[number % ${KEPT_ERRORS}] = error;
  errorNumbers[number % ${KEPT_ERRORS}] = number;
  return number;
}

function errorToPage(error) {
  const slot = keptErrors.indexOf(error);
  const number = slot < 0 ? keepError(error, 2 * errorCount++) : errorNumbers[slot];
  return new Tagged(${TAG.error}, [String(error.name), String(error.message), false, number]);
}

function errorOf([name, message, dom, number]) {
  const slot = number % ${KEPT_ERRORS};
  const known = errorNumbers[slot] === number ? keptErrors[slot] : undefined;
  if (known !== undefined && String(known.name) === name && String(known.message) === message) return known;
  const error = new (errorClasses[name] ?? Error)(message);
  if (error.name !== name) error.name = name;
${ofClass}  keepError(error, number);
  return error;
}
`;
