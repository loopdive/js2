// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node's file needs the parser of URLs and seven bindings. `util.inspect` and the comparisons of `assert` ask it only
// whether a value is a URL, and no value of a js2 program is one but by its shape, which is what Node tests too.
module.exports.isURL = (self) =>
  Boolean(self?.href && self.protocol && self.auth === undefined && self.path === undefined);
// Values and functions alike, so that a module that takes one of them when it loads fails there.
absentValues(module.exports, [
  "URL",
  "URLParse",
  "URLPattern",
  "URLSearchParams",
  "domainToASCII",
  "domainToUnicode",
  "encodeStr",
  "fileURLToPath",
  "fileURLToPathBuffer",
  "getURLHref",
  "getURLOrigin",
  "hostlessProtocol",
  "installObjectURLMethods",
  "isURLInstance",
  "pathToFileURL",
  "slashedProtocol",
  "toPathIfFileURL",
  "unsafeProtocol",
  "urlToHttpOptions",
  "urlUpdateActions",
]);
