// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// `src/string_search.h` and the comparison of `src/node_buffer.cc` in JavaScript, over arrays of bytes.

function compareBytes(left, right) {
  const shared = Math.min(left.length, right.length);
  for (let i = 0; i < shared; i++) if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  return Math.sign(left.length - right.length);
}

/** `IndexOfOffset`: where a search of `length` bytes starts, -1 for nowhere. */
function searchStart(length, offset, needleLength, forward) {
  if (offset < 0) {
    if (offset + length >= 0) return length + offset;
    return forward || needleLength === 0 ? 0 : -1;
  }
  if (offset + needleLength <= length) return offset;
  if (needleLength === 0) return length;
  return forward ? -1 : length - 1;
}

/**
 * The index of `needle` before `end`, in steps of `unit` bytes: `forward` from `offset` on, else from it back. A search
 * for a string goes from whole characters to whole characters; one for bytes takes an odd offset or length as it is.
 */
function indexOfBytes(bytes, needle, offset, forward, end, unit, isText) {
  const last = Math.min(end === undefined ? bytes.length : end, bytes.length);
  const limit = last - (last % unit);
  const start = searchStart(
    isText ? bytes.length - (bytes.length % unit) : bytes.length,
    Math.trunc(offset) || 0,
    needle.length,
    forward,
  );
  if (needle.length === 0) return Math.min(start, limit);
  if (start < 0 || needle.length < unit || needle.length > limit) return -1;
  if (forward && start + needle.length > limit) return -1;
  const compared = needle.length - (needle.length % unit);
  const from = Math.min(start, limit - compared);
  for (
    let at = forward && isText ? from + (from % unit) : from - (from % unit);
    at >= 0 && at + compared <= limit;
    at += forward ? unit : -unit
  ) {
    let matched = 0;
    while (matched < compared && bytes[at + matched] === needle[matched]) matched++;
    if (matched === compared) return at;
  }
  return -1;
}

module.exports = { compareBytes, indexOfBytes };
