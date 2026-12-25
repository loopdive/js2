// The time and the timers of the program, which its host drives. It runs before Node's modules, which find it in place
// of the functions of a system.
let now = 0;
const timers = new Set();

function next() {
  let first;
  for (const timer of timers) if (first === undefined || timer.due < first.due) first = timer;
  return first;
}

/** Runs what is due at `time`, in milliseconds since 1970. Returns how long the host may wait, or -1 for no timer. */
export function advance(time) {
  now = Math.max(now, time);
  for (let timer = next(); timer !== undefined; timer = next()) {
    if (timer.due > now) return timer.due - now;
    timers.delete(timer);
    timer.callback();
  }
  return -1;
}

Date.now = () => now;
globalThis.setTimeout = (callback, milliseconds) => {
  const timer = { callback, due: now + milliseconds };
  timers.add(timer);
  return timer;
};
globalThis.clearTimeout = (timer) => {
  timers.delete(timer);
};
