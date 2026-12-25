// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect } from "vitest";

/** Slice one workflow step out by name, up to the next sibling `- name:`. */
export function workflowStep(workflow: string, name: string): string {
  const start = workflow.indexOf(`      - name: ${name}`);
  expect(start, `step not found: ${name}`).toBeGreaterThanOrEqual(0);
  const next = workflow.indexOf("\n      - name: ", start + 1);
  return workflow.slice(start, next === -1 ? undefined : next);
}

/** The body of a step's `run: |`, as the runner hands it to bash. */
export function workflowStepScript(step: string): string {
  const marker = "\n        run: |";
  return step
    .slice(step.indexOf(marker) + marker.length)
    .split("\n")
    .map((line) => (line.startsWith("          ") ? line.slice(10) : line))
    .join("\n");
}
