// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9948) Compilation and timing failures need a working base to establish a regression.
import { readFileSync } from "node:fs";
import { measureRounds, validTimes } from "./verdict.mjs";

/** The line of a failed child that names the error. */
export function reason(error) {
  if (error.killed) return "time limit";
  return /^\S*(?:Error|Exception)\b.*/m.exec(error.stderr ?? "")?.[0] ?? String(error.message).split("\n")[0];
}

class InvalidTiming extends Error {}

/** Repeat a failed child once, including a timer that exited cleanly but reported bad data. */
export async function retry(start) {
  return start().catch(start);
}

export async function readTimes(start, count) {
  return retry(async () => {
    const stdout = await start();
    let values;
    try {
      values = JSON.parse(stdout);
    } catch {
      throw new InvalidTiming("invalid JSON from timer");
    }
    if (!validTimes(values, count)) throw new InvalidTiming("invalid measurements from timer");
    return values;
  });
}

/** Both builds share the paired timer's process and time limit. Check each separately to attribute a failure. */
async function diagnosePair(base, head, time, error) {
  if (error instanceof InvalidTiming) return { unavailable: error.message };
  try {
    await time(base.wasm);
  } catch (cause) {
    return { unavailable: `base run failed: ${reason(cause)}` };
  }
  try {
    await time(head.wasm);
  } catch (cause) {
    if (cause instanceof InvalidTiming) return { unavailable: `head run failed: ${cause.message}` };
    return { broken: reason(cause) };
  }
  return { unavailable: `paired run failed: ${reason(error)}` };
}

export async function compare(name, base, head, time) {
  if (base.error !== undefined) return { name, unavailable: `base compile failed: ${base.error}` };
  if (head.error !== undefined) return { name, broken: head.error };
  if (readFileSync(base.wasm).equals(readFileSync(head.wasm))) return { name, identical: true };
  try {
    // Every other round loads the new build first.
    const rounds = await measureRounds(async (round) =>
      round % 2 ? (await time(head.wasm, base.wasm)).reverse() : time(base.wasm, head.wasm),
    );
    return { name, rounds };
  } catch (error) {
    return { name, ...(await diagnosePair(base, head, time, error)) };
  }
}
