// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Deterministic fixture for #9668: reports the process a job ran in and what the pool told it about the other targets.
let calls = 0;
process.on("message", ({ id, source, target, asNative, besideLinear, keepsProgram, compiledWith }) => {
  if (source === "crash" && target === "standalone") process.exit(86);
  if (source === "crash beside" && besideLinear) process.exit(86);
  if (source === "hang" && target === "standalone") return;
  const seen = { pid: process.pid, call: ++calls, target, asNative, besideLinear, keepsProgram, compiledWith, id };
  process.send({ id, status: "pass", error: JSON.stringify(seen), compileMs: 0, execMs: 0 });
});

process.send({ type: "ready", pid: process.pid });
