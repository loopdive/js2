// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The parser of the binding `url` knows what a host is.
const hosts = () => requireBuiltin("internal/bootstrap/realm").internalBinding("url");
module.exports.toASCII = (host) => hosts().domainToASCII(host);
module.exports.toUnicode = (host) => hosts().domainToUnicode(host);
absentValues(module.exports, ["encodeIntoResults"]);
absent(module.exports, ["decodeUTF8", "decodeWindows1252", "encodeInto", "encodeUtf8String"]);
