// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The command line of a js2 program has no Node options, so every option has its default; the build refuses
// a module that reads one not listed.
module.exports.getCLIOptionsValues = function getCLIOptionsValues() {
  return {
    "--abort-on-uncaught-exception": false,
    "--async-context-frame": true,
    "--diagnostic-dir": "",
    "--disable-warning": [],
    "--dns-result-order": "",
    "--enable-source-maps": false,
    "--eval": undefined,
    "--experimental-print-required-tla": false,
    "--experimental-stream-iter": false,
    "--insecure-http-parser": false,
    "--max-http-header-size": 16384,
    "--network-family-autoselection": true,
    "--network-family-autoselection-attempt-timeout": 250,
    // `--no-X` answers for the option `--X`.
    "--no-deprecation": false,
    "--pending-deprecation": false,
    "--permission": false,
    "--redirect-warnings": "",
    "--unhandled-rejections": "",
    "--use-env-proxy": false,
  };
};
absent(module.exports, [
  "getCLIOptionsInfo",
  "getEmbedderOptions",
  "getEnvOptionsInputType",
  "getNamespaceOptionsInputType",
  "getOptionsAsFlags",
  "parseNodeOptionsEnvVar",
]);
absentValues(module.exports, ["envSettings", "types"]);
