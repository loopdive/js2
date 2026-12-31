// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * Gives the outputs of a program without a system a `write`. `print` takes whole lines only: what comes after the last
 * one waits for its end, or for `flush`, which this answers.
 */
module.exports = function printed(requireBuiltin, print) {
  const { process } = requireBuiltin.library;
  let rest = "";
  function write(chunk, encoding, callback = encoding) {
    const isText = typeof chunk === "string";
    rest += isText ? chunk : requireBuiltin("buffer").Buffer.from(chunk).toString();
    const end = rest.lastIndexOf("\n");
    if (end >= 0) print(rest.slice(0, end));
    rest = rest.slice(end + 1);
    if (typeof callback === "function") process.nextTick(callback);
    return true;
  }
  process.stdout.write = write;
  process.stderr.write = write;
  return () => {
    if (rest !== "") print(rest);
    rest = "";
  };
};
