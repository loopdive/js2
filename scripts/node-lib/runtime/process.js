// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The `process` that Node's own modules see. The build names `cwd`: a js2 program has no working directory. What js2
// lacks of Node 24's `process` is declared below; a program's own files never get this object.
module.exports = {
  platform: "linux",
  arch: "x64",
  // js2 has none of the three. Node has no such key then either, but the build asks for a word on each one read.
  versions: { node: "24.24.0", amaro: undefined, openssl: undefined },
  features: {},
  env: {},
  noDeprecation: undefined,
  cwd: () => cwd,
  // js2 has no such stream; Node's modules ask whether it is a terminal, to color their messages.
  stderr: { isTTY: false, columns: undefined },
};
// prettier-ignore
absentValues(module.exports, [
  "_eval", "_events", "_eventsCount", "_exiting", "_maxListeners", "_preload_modules", "allowedNodeEnvironmentFlags",
  "argv", "argv0", "config", "debugPort", "domain", "execArgv", "execPath", "exitCode", "finalization",
  "moduleLoadList", "pid", "ppid", "release", "report", "sourceMapsEnabled", "stdin", "stdout", "title",
  "version",
]);
// prettier-ignore
absentValues(module.exports.features, [
  "cached_builtins", "debug", "inspector", "ipv6", "openssl_is_boringssl", "quic", "require_module", "tls", "tls_alpn",
  "tls_ocsp", "tls_sni", "typescript", "uv",
], "features.");
// prettier-ignore
absent(module.exports, [
  "_debugEnd", "_debugProcess", "_fatalException", "_getActiveHandles", "_getActiveRequests", "_kill", "_linkedBinding",
  "_rawDebug", "_startProfilerIdleNotifier", "_stopProfilerIdleNotifier", "_tickCallback", "abort", "addListener",
  "availableMemory", "binding", "chdir", "constrainedMemory", "cpuUsage", "dlopen", "emit", "emitWarning",
  "eventNames", "execve", "exit", "getActiveResourcesInfo", "getBuiltinModule", "getMaxListeners", "getegid", "geteuid",
  "getgid", "getgroups", "getuid", "hasUncaughtExceptionCaptureCallback", "hrtime", "initgroups", "kill",
  "listenerCount", "listeners", "loadEnvFile", "memoryUsage", "nextTick", "off", "on", "once", "openStdin",
  "prependListener", "prependOnceListener", "rawListeners", "reallyExit", "ref", "removeAllListeners", "removeListener",
  "resourceUsage", "setMaxListeners", "setSourceMapsEnabled", "setUncaughtExceptionCaptureCallback", "setegid",
  "seteuid", "setgid", "setgroups", "setuid", "threadCpuUsage", "umask", "unref", "uptime",
]);
absent(module.exports.stderr, ["getColorDepth", "hasColors", "write"]);
