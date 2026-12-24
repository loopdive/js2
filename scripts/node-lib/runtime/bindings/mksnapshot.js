// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// A js2 program never runs to build a start-up snapshot.
module.exports.isBuildingSnapshotBuffer = new Uint8Array(1);
module.exports.anonymousMainPath = "__node_anonymous_main";
module.exports.setSerializeCallback = () => {};
module.exports.setDeserializeCallback = () => {};
module.exports.setDeserializeMainFunction = () => {};
absent(module.exports, ["compileSerializeMain", "runEmbedderPreload"]);
