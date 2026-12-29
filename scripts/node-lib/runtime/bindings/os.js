// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The system `process.platform` and `process.arch` name. `os` asks for these four when it loads: what the program cannot
// know, the version and the release, is empty.
module.exports.getOSInformation = () => ["Linux", "", "", "x86_64"];
module.exports.isBigEndian = false;
// A program without a host user has its own root as home. Only consult the program's environment.
if (requireBuiltin.library.givenFiles) {
  module.exports.getHomeDirectory = () => requireBuiltin.library.process.env.HOME ?? "/";
} else {
  absent(module.exports, ["getHomeDirectory"]);
}
// A js2 program has one thread.
module.exports.getAvailableParallelism = () => 1;
// `os.cpus()` is then empty, Node's answer where the system does not describe its processors.
module.exports.getCPUs = () => undefined;
// The launcher can supply the physical memory of the machine running the program.
const memory = requireBuiltin.library.totalMemory;
if (memory === undefined) absent(module.exports, ["getTotalMem"]);
else module.exports.getTotalMem = () => memory;
// Of each address its interface, itself, its net, its family, the hardware's address, whether only the machine itself
// reaches it, and the number of the interface for IPv6.
module.exports.getInterfaceAddresses = () => [
  ...["lo", "127.0.0.1", "255.0.0.0", "IPv4", "00:00:00:00:00:00", true, -1],
  ...["lo", "::1", "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "IPv6", "00:00:00:00:00:00", true, 0],
];
absent(module.exports, [
  "getFreeMem",
  "getHostname",
  "getLoadAvg",
  "getPriority",
  "getUptime",
  "getUserInfo",
  "setPriority",
]);
