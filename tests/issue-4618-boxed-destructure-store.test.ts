// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#4618) A variable from a destructuring that an inner function reads, and that changes after an `await`.
import { expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

const SOURCE = `
var exports_obj: any = {};
exports_obj.Fragment = Symbol.for("react.fragment");
exports_obj.n = 5;
const NS: any = exports_obj;
async function act(cb: any): Promise<any> { return await cb(); }
export async function t(): Promise<string> {
  let {Fragment, n} = NS;
  const read = () => typeof Fragment + ":" + String(n);
  await act(() => { n = n + 1; });
  return read() + "," + typeof Fragment + "," + String(Fragment === NS.Fragment);
}
`;

it("the inner function sees the new value", async () => {
  const js2 = await js2Exports(SOURCE, { skipSemanticDiagnostics: true });
  const answer = await js2.t!();
  expect(answer).toBe("symbol:6,symbol,true");
  expect(answer).toBe(await nodeExports(SOURCE).t!());
});
