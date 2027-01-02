// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The part of Chai's `assert` that the packages' own tests use.
import { check, looksLike, mismatch, same, text, thrownBy } from "./checks.js";

export function assert(value, message) {
  check(value, message, "expected a true value, got " + text(value));
}
const differs = (actual, message) => message ?? "both are " + text(actual);
Object.assign(assert, {
  ok: assert,
  isOk: assert,
  notOk: (value, message) => check(!value, message, "expected a false value, got " + text(value)),
  // eslint-disable-next-line eqeqeq
  equal: (actual, expected, message) => check(actual == expected, message, mismatch(actual, expected)),
  // eslint-disable-next-line eqeqeq
  notEqual: (actual, expected, message) => check(actual != expected, differs(actual, message)),
  strictEqual: (actual, expected, message) => check(actual === expected, message, mismatch(actual, expected)),
  notStrictEqual: (actual, expected, message) => check(actual !== expected, differs(actual, message)),
  deepEqual: (actual, expected, message) => check(same(actual, expected), message, mismatch(actual, expected)),
  notDeepEqual: (actual, expected, message) => check(!same(actual, expected), message, "both are alike"),
  isTrue: (value, message) => check(value === true, message, "expected true, got " + text(value)),
  isFalse: (value, message) => check(value === false, message, "expected false, got " + text(value)),
  isNull: (value, message) => check(value === null, message, "expected null, got " + text(value)),
  isUndefined: (value, message) => check(value === undefined, message, "expected undefined, got " + text(value)),
  isDefined: (value, message) => check(value !== undefined, message, "expected a value"),
  isAbove: (value, limit, message) => check(value > limit, message, text(value) + " is not above " + text(limit)),
  isBelow: (value, limit, message) => check(value < limit, message, text(value) + " is not below " + text(limit)),
  isAtMost: (value, limit, message) => check(value <= limit, message, text(value) + " is above " + text(limit)),
  isArray: (value, message) => check(Array.isArray(value), message, "expected an array"),
  instanceOf: (value, kind, message) => check(value instanceof kind, message, "another kind of value"),
  include: (whole, part, message) =>
    check(
      typeof whole === "object" && !Array.isArray(whole) ? looksLike(whole, part) : whole.includes(part),
      message,
      "not included",
    ),
  match: (value, pattern, message) => check(pattern.test(value), message, text(value) + " does not match"),
  notMatch: (value, pattern, message) => check(!pattern.test(value), message, text(value) + " matches"),
  lengthOf: (value, length, message) => check(value.length === length, message, mismatch(value.length, length)),
  fail: (message) => check(false, message, "failed"),
  throws(call, ...expected) {
    for (const part of expected.length > 0 ? expected : [undefined]) thrownBy(call, part);
  },
  doesNotThrow: (call) => void call(),
});
export default assert;
