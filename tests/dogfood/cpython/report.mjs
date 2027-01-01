// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { createHash } from "node:crypto";
import { VERSION } from "./snapshot.mjs";

// Cross-checked against the paths in the release and libregrtest's SPLITTESTDIRS.
const INVENTORY = "612957eae9257544d846bdb2ec72232b4dd802c076ad16e0299c534cc270dc8b";
const MARKER = "\nJS2-CPYTHON ";
const EVENTS = ["passed", "failures", "errors", "skipped", "expectedFailures", "unexpectedSuccesses"];

/** Interpret CPython's -M units before starting a guest, then verify its own reading. */
export function memoryBytes(limit) {
  if (limit === undefined) return undefined;
  const match = /^(\d+(?:\.\d+)?)([kmgt])b?$/i.exec(limit);
  if (match) {
    const shift = 10 * ("kmgt".indexOf(match[2].toLowerCase()) + 1);
    const bytes = Math.trunc(Number(match[1]) * 2 ** shift);
    if (Number.isSafeInteger(bytes) && bytes >= 2 ** 31 - 1) return bytes;
  }
  throw new Error("Invalid CPython memory limit");
}

function record(output, name, memlimit) {
  const parts = output.split(MARKER);
  if (parts.length !== 2) throw new Error("Missing or repeated CPython report");
  const row = JSON.parse(parts[1]);
  if (row.module !== name || row.version !== VERSION) throw new Error("Wrong module or CPython version");
  if (row.memlimit !== memlimit || row.memoryBytes !== memoryBytes(memlimit))
    throw new Error("Missing or wrong CPython memory limit");
  return row;
}

export function selection(output, requested, memlimit) {
  const { modules, writeBytecode } = record(output, "", memlimit);
  if (!Array.isArray(modules) || createHash("sha256").update(modules.join("\n")).digest("hex") !== INVENTORY)
    throw new Error("Incomplete CPython test inventory");
  if (typeof writeBytecode !== "boolean") throw new Error("Missing CPython bytecode setting");
  if (new Set(requested).size !== requested.length) throw new Error("Repeated module");
  for (const name of requested) {
    if (!modules.includes(name)) throw new Error("Unknown CPython test module " + name);
  }
  return { available: modules.length, names: requested.length ? requested : modules, writeBytecode };
}

function outcome(row) {
  if (typeof row.skip === "string") return "module-skip";
  if (typeof row.error === "string") return "module-error";
  if (
    ![row.ran, row.discovered].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    !EVENTS.every((field) => Array.isArray(row[field])) ||
    row.passed.length > row.ran ||
    !row.passed.every((id) => typeof id === "string" && id.length > 0)
  )
    throw new Error("Invalid unittest result");
  if (row.errors.length || row.failures.length || row.unexpectedSuccesses.length) return "failed";
  if (row.skipped.length || row.expectedFailures.length || row.ran !== row.discovered || row.passed.length !== row.ran)
    return "incomplete";
  return row.ran ? "passed" : "empty";
}

export async function measure(run, name, memlimit) {
  try {
    const row = record(await run(name, memlimit), name, memlimit);
    return { ...row, status: outcome(row) };
  } catch (error) {
    return { module: name, status: error.message === "timeout" ? "timeout" : "runner-error", error: error.message };
  }
}

export function summary({ available, names, writeBytecode }, rows) {
  if (!names.length || names.length !== rows.length || rows.some((row, i) => row.module !== names[i]))
    throw new Error("Incomplete result set");
  const modules = {};
  const counts = { discovered: 0, ran: 0, ...Object.fromEntries(EVENTS.map((key) => [key, 0])) };
  for (const row of rows) {
    modules[row.status] = (modules[row.status] ?? 0) + 1;
    if (!row.passed) continue;
    counts.discovered += row.discovered;
    counts.ran += row.ran;
    for (const field of EVENTS) counts[field] += row[field].length;
  }
  const selectedPassed = modules.passed === names.length && counts.passed > 0;
  return {
    available,
    writeBytecode,
    selected: names.length,
    modules,
    counts,
    selectedPassed,
    fullSuitePassed: selectedPassed && names.length === available,
  };
}
