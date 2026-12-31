// #2918: an object literal in front of a chain of `then` once made invalid Wasm, because the functions that the literal
// needs were added after the calls of the chain had been numbered.
import { expect, it } from "vitest";
import { printedLines } from "./helpers/both-answers.js";

it("#2918 an object literal before a chain of `then`", async () => {
  expect(
    await printedLines(`
      function done(value) { console.log(value === undefined ? "done" : "failed"); }
      function all() {
        const o = {};
        Promise.all([Promise.resolve(1), Promise.resolve(2)])
          .then((a) => { console.log(a.length, a[1]); }, (e) => {})
          .then(done, done);
        return Object.keys(o).length;
      }
      function one() {
        const o = { x: 1 };
        Promise.resolve(1).then((v) => { console.log(v); }, (e) => {}).then(done, done);
        return o.x;
      }
      console.log(all(), one());
    `),
  ).toEqual(["0 1", "1", "2 2", "done", "done"]);
});
