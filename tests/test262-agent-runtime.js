// (#4365) The Test262 host's agents (`$262.agent`, test262 INTERPRETING.md) on a host with one thread. The harness
// assembly adds this file, after the runtime shim and before the includes, to a test whose body uses `$262.agent`,
// together with `__js2wasm_agent_programs`: the agent texts the body starts, compiled ahead as generator functions
// (test262-agent-programs.ts). Every Atomics call of an agent yields, and so does each poll of a wait, so an
// agent runs only when the main program lets it: at `broadcast`, `getReport`, `sleep` and each of its own calls of an
// Atomics function on an element (`__js2wasm_agent_scheduler`). Running other agents at an atomic operation is one
// interleaving of the memory model. All agents share the main program's realm and scope: a read of a binding an
// agent text does not declare and no fresh realm has throws its ReferenceError (`unbound`), and a text that writes
// one, asks its `typeof` or names `globalThis` has no program (test262-agent-programs.ts).
//
// The waits are the realm's waiter list (`Atomics.waitAsync`, src/ir/program/dynamic-agent-waiters.ts): a notify of
// any agent wakes them in their order, and `__js2wasm_agent_woken` reads the outcome. Time is the waiters' clock: it
// passes when `sleep` asks it to, and each read of `monotonicNow` takes a millisecond, so that a loop that polls the
// time ends; then the waits whose timeout ended time out (`__js2wasm_agent_clock`).
//
// On a host without these private entries (the JS-host lane, the legacy compiler) `$262.agent` stays absent.
(function (host) {
  try {
    __js2wasm_agent_clock(0);
  } catch (error) {
    if (
      error instanceof ReferenceError &&
      typeof error.message === "string" &&
      error.message.indexOf("__js2wasm_agent_clock") !== -1
    ) {
      return;
    }
    throw error;
  }
  // What a poll of an agent that cannot go on yields.
  var BLOCKED = {};
  // At most this many steps of each agent per turn: an agent that spins waits for the main program.
  var ROUNDS = 64;
  // A program that makes no step and no report in this many turns, or this many steps in all, never ends.
  var IDLE_TURNS = 100000;
  var STEPS = 10000000;
  var agents = [];
  var reports = [];
  var thrown = [];
  var running = false;
  var idle = 0;
  var steps = 0;

  function monotonicNow() {
    return __js2wasm_agent_clock(1);
  }

  // The value of a hole's text `piece`, or undefined where it is none of the literals a hole reads as: the canonical
  // string of a non-negative finite Number, or a non-negative BigInt's followed by `n`. A substitution prints a BigInt
  // without its `n`; the `n` comes from a string, as in wait/bigint/value-not-equal.js (`value = "42n"`).
  function literal(piece) {
    if (piece.charAt(0) === "-") return undefined;
    if (piece.charAt(piece.length - 1) !== "n") {
      var number = Number(piece);
      return isFinite(number) && String(number) === piece ? number : undefined;
    }
    var digits = piece.slice(0, -1);
    try {
      var bigint = BigInt(digits);
      return String(bigint) === digits ? bigint : undefined;
    } catch (error) {
      return undefined;
    }
  }

  // The values of the holes of `text` in `statics`, the text's parts around them, or null where it differs.
  function holes(text, statics) {
    var at = statics[0].length;
    if (text.slice(0, at) !== statics[0]) return null;
    var values = [];
    for (var k = 1; k < statics.length; k++) {
      var last = k === statics.length - 1;
      var end = last ? text.length - statics[k].length : text.indexOf(statics[k], at);
      if (end < at || (last && text.slice(end) !== statics[k])) return null;
      var value = literal(text.slice(at, end));
      if (value === undefined) return null;
      values.push(value);
      at = end + statics[k].length;
    }
    return at === text.length ? values : null;
  }

  // The generator of the compiled program whose text `text` is, or the TypeError of a text the compiler never saw.
  function program(text, agent) {
    var compiled = typeof __js2wasm_agent_programs === "function" ? __js2wasm_agent_programs() : [];
    for (var i = 0; i < compiled.length; i++) {
      var values = holes(String(text), compiled[i][0]);
      if (values !== null) return compiled[i][1].apply(undefined, [agent.host, agent.operations].concat(values));
    }
    throw new TypeError("$262.agent.start: no agent program was compiled for this text");
  }

  function newAgent() {
    var agent = { steps: null, callback: null };
    agent.host = {
      agent: {
        receiveBroadcast: function (callback) {
          agent.callback = callback;
        },
        report: function (value) {
          reports.push(String(value));
        },
        leaving: function () {},
        monotonicNow: monotonicNow,
      },
    };
    agent.operations = {
      wait: function* (typedArray, index, value, timeout) {
        return yield* agent.operations.outcome(Atomics.waitAsync(typedArray, index, value, timeout).value);
      },
      // The string that `value`, the one of a result of `Atomics.waitAsync`, is or that its promise is fulfilled with.
      outcome: function* (value) {
        if (typeof value === "string") return value;
        var outcome;
        while ((outcome = __js2wasm_agent_woken(value)) === undefined) yield BLOCKED;
        return outcome;
      },
      sleep: function* (ms) {
        var end = __js2wasm_agent_clock(0) + Number(ms);
        while (__js2wasm_agent_clock(0) < end) yield BLOCKED;
      },
      // A read of a binding the agent does not have, which the main program may have.
      unbound: function (name) {
        throw new ReferenceError(name + " is not defined");
      },
    };
    return agent;
  }

  // One step of `agent`: whether it went on. What an agent throws ends that agent only, as an agent of a real host
  // runs on a thread of its own; the hang guard names it.
  function step(agent) {
    var next;
    try {
      next = agent.steps.next();
    } catch (error) {
      agent.steps = null;
      thrown.push(String(error));
      return true;
    }
    if (next.done) agent.steps = null;
    return next.value !== BLOCKED;
  }

  // Runs the agents in turn until none goes on or each made ROUNDS steps; nothing while an agent runs.
  function turn() {
    if (running) return;
    running = true;
    var reported = reports.length;
    var moved = false;
    try {
      for (var round = 0; round < ROUNDS; round++) {
        var any = false;
        for (var i = 0; i < agents.length; i++) {
          if (agents[i].steps !== null && step(agents[i])) any = true;
          if (++steps > STEPS) throw new Error("$262.agent: the agents ran " + STEPS + " steps");
        }
        if (!any) break;
        moved = true;
      }
    } finally {
      running = false;
    }
    idle = moved || reports.length !== reported ? 0 : idle + 1;
    if (idle > IDLE_TURNS) {
      throw new Error(
        "$262.agent: no agent can go on" + (thrown.length > 0 ? "; agents threw " + thrown.join(", ") : ""),
      );
    }
  }

  __js2wasm_agent_scheduler(turn);
  host.agent = {
    start: function (text) {
      var agent = newAgent();
      agent.steps = program(text, agent);
      agents.push(agent);
    },
    broadcast: function (buffer, id) {
      turn();
      for (var i = 0; i < agents.length; i++) {
        var agent = agents[i];
        if (agent.callback !== null && agent.steps === null) agent.steps = agent.callback(buffer, id);
      }
      turn();
    },
    getReport: function () {
      turn();
      return reports.length > 0 ? reports.shift() : null;
    },
    sleep: function (ms) {
      turn();
      __js2wasm_agent_clock(Number(ms));
      turn();
    },
    monotonicNow: monotonicNow,
  };
})($262);
