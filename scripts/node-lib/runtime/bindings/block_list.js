// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// js2 has no parser for the addresses that these two hold.
Object.assign(module.exports, { AF_INET: 2, AF_INET6: 10 });
absent(module.exports, ["BlockList", "SocketAddress"]);
