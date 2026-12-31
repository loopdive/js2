// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// What `structuredClone` and `postMessage` ask an object of Node's for.
for (const name of ["clone", "deserialize", "transfer", "transfer_list"])
  module.exports[`messaging_${name}_symbol`] = Symbol(`messaging_${name}_symbol`);
// Where the async hooks keep the ids of a resource and what it stands for.
for (const name of ["async_id", "owner", "resource", "trigger_async_id"])
  module.exports[`${name}_symbol`] = Symbol(`${name}_symbol`);
// What the ports of `MessageChannel` call, and the answer of one without a message.
for (const name of ["handle_onclose", "no_message_symbol", "oninit"]) module.exports[name] = Symbol(name);
// Where a connection of TLS keeps the callback for a key known to both ends.
module.exports.onpskexchange = Symbol("onpskexchange");
