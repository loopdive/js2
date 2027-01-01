// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Moves bytes between a descriptor that does not wait and the memory of the binding `wasi`. */
const { library } = requireBuiltin;
const { ERROR, WORDS, BYTES, BYTES_SIZE, loadWord, storeNumber } = library.internalBinding("wasi");
// By name: a call of a member of an object is not one of the host's functions to js2, but one of any.
const { fd_read, fd_write } = library.internalBinding("wasi");

/** Where a call leaves its answer, and the one buffer of a call. */
const [RESULT, VECTOR] = [WORDS + 8, WORDS + 16];

const [NOT_READY, FAILED] = [-1, -2];
/** The one vector of a call, for `length` bytes. */
function vector(length) {
  storeNumber(VECTOR, BYTES);
  storeNumber(VECTOR + 4, length);
  return VECTOR;
}
/** How many bytes a call moved that ended with `error`, or one of these. */
function moved(error) {
  if (error !== 0) return error === ERROR.again ? NOT_READY : FAILED;
  return loadWord(RESULT);
}

module.exports = {
  NOT_READY,
  FAILED,
  /** Reads to `BYTES`; answers how many, 0 at the end. */
  readOnce: (descriptor) => moved(fd_read(descriptor, vector(BYTES_SIZE), 1, RESULT)),
  /** Writes `length` bytes from there. */
  writeOnce: (descriptor, length) => moved(fd_write(descriptor, vector(length), 1, RESULT)),
};
