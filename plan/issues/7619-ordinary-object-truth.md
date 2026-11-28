---
id: 7619
title: "Use ordinary object literal provenance in ToBoolean"
status: done
created: 2026-11-28
completed: 2026-11-28
priority: high
feasibility: medium
task_type: implementation
goal: ir-full-coverage
es_edition: ES5
related: [7354, 7266]
---

A Prepared ordinary object literal produces an external reference. Use the same source proof as dynamic boxing to establish that the constructed value is an object. All condition sites can then use its known truthiness after evaluating the literal. Unary NOT uses the shared condition conversion for every supported carrier.

The ES5 original S11.4.9_A3_T5 exercises a direct object literal and a function expression. The Node comparison also covers field evaluation, an abrupt initializer, and a getter and conversion method that would throw if invoked.
