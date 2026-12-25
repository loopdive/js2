// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// What `structuredClone` and `postMessage` ask an object of Node's for.
for (const name of ["clone", "deserialize", "transfer", "transfer_list"])
  module.exports[`messaging_${name}_symbol`] = Symbol(`messaging_${name}_symbol`);
// Where the async hooks keep the ids of a resource and what it stands for.
for (const name of ["async_id", "owner", "resource", "trigger_async_id"])
  module.exports[`${name}_symbol`] = Symbol(`${name}_symbol`);
