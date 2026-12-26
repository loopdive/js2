// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// What runs once the program's current callback has ended: Node's `process.nextTick` for this module.
let jobs = [];
let isRunning = false;

function runJobs() {
  isRunning = true;
  while (jobs.length > 0) {
    const now = jobs;
    jobs = [];
    for (let index = 0; index < now.length; index++) now[index]();
  }
  isRunning = false;
}

/** Runs `work`, which comes from outside the program, and then what it has put off. */
function enter(work) {
  isRunning = true;
  work();
  runJobs();
}

function later(job) {
  jobs.push(job);
  if (isRunning) return;
  isRunning = true;
  Promise.resolve().then(runJobs);
}

module.exports = { enter, later };
