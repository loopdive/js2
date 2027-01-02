// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// uvu/assert
import { check, isExpectedError, mismatch, same, text, thrownBy } from "./checks.js";

export const ok = (value, message) => check(value, message, "expected a true value, got " + text(value));
export const equal = (actual, expected, message) => check(same(actual, expected), message, mismatch(actual, expected));
export const type = (value, name, message) => check(typeof value === name, message, mismatch(typeof value, name));
export const instance = (value, kind, message) => check(value instanceof kind, message, "another kind of value");
export const unreachable = (message) => check(false, message, "expected not to get here");

const matches = (value, pattern) => (typeof pattern === "string" ? value.includes(pattern) : pattern.test(value));
export const match = (value, pattern, message) =>
  check(matches(value, pattern), message, text(value) + " does not match");

export function is(actual, expected, message) {
  check(actual === expected, message, mismatch(actual, expected));
}
is.not = (actual, expected, message) => check(actual !== expected, message, "both are " + text(actual));

export function throws(call, expected, message) {
  const isMessage = typeof expected === "string" && message === undefined;
  thrownBy(call, isMessage ? undefined : expected, isMessage ? expected : message);
}

export function not(value, message) {
  check(!value, message, "expected a false value, got " + text(value));
}
not.ok = not;
not.equal = (actual, expected, message) => check(!same(actual, expected), message, "both are alike");
not.type = (value, name, message) => check(typeof value !== name, message, "its type is " + name);
not.instance = (value, kind, message) => check(!(value instanceof kind), message, "it is an instance");
not.match = (value, pattern, message) => check(!matches(value, pattern), message, text(value) + " matches");
not.throws = function (call, expected, message) {
  try {
    call();
  } catch (error) {
    const isOther = expected !== undefined && typeof expected !== "string" && !isExpectedError(error, expected);
    check(isOther, message, "it threw " + text(error && error.message));
  }
};
