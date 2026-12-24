// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// js2 has no trace events, so no category is ever enabled: the buffer that Node polls holds 0.
module.exports.getCategoryEnabledBuffer = () => new Uint8Array(1);
module.exports.isTraceCategoryEnabled = () => false;
module.exports.setTraceCategoryStateUpdateHandler = () => {};
module.exports.trace = () => {};
absent(module.exports, ["CategorySet", "getEnabledCategories"]);
