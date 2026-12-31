// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Says that the program may start no process, as Node's permission model does. */
module.exports.denySpawn = function denySpawn(file) {
  const error = new Error("Access to this API has been restricted. Use --allow-child-process to manage permissions.");
  error.code = "ERR_ACCESS_DENIED";
  error.permission = "ChildProcess";
  error.resource = file;
  throw error;
};
