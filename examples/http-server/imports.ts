/** What the program asks of its host. */
export const imports = {
  env: {
    // `new Date()` asks for the time.
    __date_now: Date.now,
    // These two belong to js2's own timers. `clock.js` puts the program's in their place, so nothing ever waits on them.
    __monotonic_now: () => performance.now(),
    __wake_after: () => {},
  },
};
