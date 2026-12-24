// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node's file reads the source line of an error, for the message of `assert.ok(value)`. A js2 program does not hold its
// own text, and `undefined` is Node's answer for a source it cannot find: the message then leaves the expression out.
module.exports.getErrorSourceLocation = () => undefined;
module.exports.getErrorSourceExpression = () => undefined;
