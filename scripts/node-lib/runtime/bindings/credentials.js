// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The environment of a js2 program is empty (`process.env`), so no variable names another directory.
module.exports.getTempDir = () => "/tmp";
module.exports.safeGetenv = () => undefined;
absentValues(module.exports, ["implementsPosixCredentials"]);
absent(module.exports, [
  "getegid",
  "geteuid",
  "getgid",
  "getgroups",
  "getuid",
  "initgroups",
  "setegid",
  "seteuid",
  "setgid",
  "setgroups",
  "setuid",
]);
