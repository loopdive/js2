// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The system `process.platform` and `process.arch` name. `os` asks for these four when it loads: what the program cannot
// know, the version and the release, is empty.
module.exports.getOSInformation = () => ["Linux", "", "", "x86_64"];
module.exports.isBigEndian = false;
// A js2 program has one thread.
module.exports.getAvailableParallelism = () => 1;
// `os.cpus()` is then empty, Node's answer where the system does not describe its processors.
module.exports.getCPUs = () => undefined;
absent(module.exports, [
  "getFreeMem",
  "getHomeDirectory",
  "getHostname",
  "getInterfaceAddresses",
  "getLoadAvg",
  "getPriority",
  "getTotalMem",
  "getUptime",
  "getUserInfo",
  "setPriority",
]);
