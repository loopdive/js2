// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9761) A console task names a debugger stack. Without an inspector, only the task's identity,
 * validation and synchronous execution of the callback are observable.
 */
const tasks = new WeakSet<object>();
const addTask = tasks.add;
const isTask = tasks.has;
const apply = Reflect.apply;
const TaskError = Error;

function run(this: object, ...args: unknown[]): unknown {
  const callback = args[0];
  if (typeof callback !== "function") throw new TaskError("First argument must be a function.");
  if (!apply(isTask, tasks, [this])) throw new TaskError("'run' called with illegal receiver.");
  return callback();
}

const methods = {
  createTask(...args: unknown[]) {
    const name = args[0];
    if (typeof name !== "string" || name === "") throw new TaskError("First argument must be a non-empty string.");
    const task = { run };
    apply(addTask, tasks, [task]);
    return task;
  },
};

Object.defineProperty(console, "createTask", {
  value: methods.createTask,
  writable: true,
  configurable: true,
  enumerable: true,
});

export {};
