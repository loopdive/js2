// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The names of the Web Locks API; js2 grants no lock.
Object.assign(module.exports, {
  LOCK_MODE_SHARED: "shared",
  LOCK_MODE_EXCLUSIVE: "exclusive",
  LOCK_STOLEN_ERROR: "LOCK_STOLEN",
});
absent(module.exports, ["query", "request"]);
