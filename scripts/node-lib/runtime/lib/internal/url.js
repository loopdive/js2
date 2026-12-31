// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node's file needs the parser of URLs and seven bindings. `fs`, `util.inspect` and the comparisons of `assert` ask it only
// whether a value is a URL. For `inspect` no value is one: a program that makes one holds Node's file.
module.exports.URL = class URL {};
// The comparisons go by a value's shape, in Node too.
module.exports.isURL = (self) =>
  Boolean(self?.href && self.protocol && self.auth === undefined && self.path === undefined);
/** For a path of `fs`, which may be a URL. */
module.exports.toPathIfFileURL = (value) => (module.exports.isURL(value) ? module.exports.fileURLToPath(value) : value);
// `crypto` takes them when it loads, for a key whose place a URL tells.
module.exports.isURLInstance = module.exports.isURL;
absent(module.exports, ["fileURLToPath", "getURLHref"]);
// Values and functions alike, so that a module that takes one of them when it loads fails there.
absentValues(module.exports, [
  "URLParse",
  "URLPattern",
  "URLSearchParams",
  "domainToASCII",
  "domainToUnicode",
  "encodeStr",
  "fileURLToPathBuffer",
  "getURLOrigin",
  "hostlessProtocol",
  "installObjectURLMethods",
  "pathToFileURL",
  "slashedProtocol",
  "unsafeProtocol",
  "urlToHttpOptions",
  "urlUpdateActions",
]);
