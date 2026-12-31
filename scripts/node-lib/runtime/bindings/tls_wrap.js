// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// js2 has the names of TLS, for the programs that load them beside HTTP, and no TLS.
module.exports.HAVE_SSL_TRACE = false;
absent(module.exports, ["TLSWrap", "wrap"]);
