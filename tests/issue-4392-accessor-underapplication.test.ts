import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";

const SOURCE = `
export function irRead(receiver) {
  return receiver.value;
}

export function getterProof() {
  var receiver = {};
  Object.defineProperty(receiver, "value", {
    get: function (unusedA, unusedB) {
      return arguments.length === 0 && unusedA === undefined && unusedB === undefined ? 42 : -1;
    }
  });
  return irRead(receiver);
}

export function setterProof() {
  var receiver = {};
  var seen = 0;
  var argc = 0;
  Object.defineProperty(receiver, "value", {
    set: function (value, unused) {
      seen = value;
      argc = arguments.length;
    }
  });
  receiver.value = 37;
  return seen === 37 && argc === 1 ? 1 : 0;
}

export function exactArityControl() {
  var receiver = {};
  var seen = 0;
  Object.defineProperty(receiver, "value", {
    get: function () { return seen; },
    set: function (value) { seen = value; }
  });
  receiver.value = 19;
  return receiver.value;
}
`;

describe("#4392 standalone property accessor under-application", () => {
  it("pads omitted accessor formals while preserving the real arguments.length", async () => {
    const exports = await js2Exports(SOURCE, { fileName: "accessors.js", skipSemanticDiagnostics: true });
    expect(exports.getterProof!()).toBe(42);
    expect(exports.setterProof!()).toBe(1);
    expect(exports.exactArityControl!()).toBe(19);
  });
});
