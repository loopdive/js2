// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#7144 binary operands: selector ⇔ from-ast", () => {
  itAnswersAsNode([
    [
      "'+' over every pair of operand families",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n + n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (2)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n + true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (3)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n + s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (4)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n + m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (5)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n + a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (6)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true + n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (7)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true + true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (8)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true + s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (9)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true + m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (10)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true + a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (11)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s + n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (12)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s + true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (13)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s + s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (14)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s + m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (15)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s + a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (16)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m + n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (17)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m + true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (18)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m + s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (19)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m + m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (20)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m + a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (21)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a + n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (22)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a + true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (23)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a + s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (24)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a + m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'+' over every pair of operand families (25)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a + a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n - n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (2)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n - true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (3)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n - s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (4)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n - m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (5)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n - a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (6)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true - n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (7)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true - true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (8)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true - s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (9)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true - m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (10)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true - a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (11)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s - n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (12)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s - true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (13)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s - s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (14)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s - m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (15)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s - a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (16)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m - n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (17)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m - true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (18)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m - s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (19)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m - m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (20)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m - a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (21)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a - n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (22)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a - true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (23)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a - s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (24)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a - m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'-' over every pair of operand families (25)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a - a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n | n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (2)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n | true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (3)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n | s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (4)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n | m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (5)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n | a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (6)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true | n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (7)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true | true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (8)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true | s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (9)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true | m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (10)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true | a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (11)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s | n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (12)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s | true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (13)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s | s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (14)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s | m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (15)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s | a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (16)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m | n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (17)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m | true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (18)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m | s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (19)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m | m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (20)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m | a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (21)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a | n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (22)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a | true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (23)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a | s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (24)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a | m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'|' over every pair of operand families (25)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a | a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n < n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (2)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n < true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (3)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n < s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (4)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n < m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (5)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n < a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (6)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true < n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (7)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true < true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (8)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true < s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (9)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true < m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (10)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true < a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (11)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s < n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (12)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s < true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (13)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s < s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (14)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s < m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (15)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s < a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (16)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m < n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (17)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m < true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (18)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m < s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (19)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m < m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (20)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m < a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (21)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a < n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (22)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a < true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (23)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a < s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (24)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a < m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'<' over every pair of operand families (25)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a < a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n === n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (2)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n === true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (3)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n === s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (4)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n === m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (5)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n === a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (6)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true === n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (7)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true === true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (8)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true === s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (9)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true === m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (10)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = true === a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (11)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s === n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (12)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s === true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (13)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s === s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (14)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s === m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (15)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s === a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (16)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m === n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (17)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m === true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (18)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m === s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (19)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m === m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (20)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m === a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (21)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a === n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (22)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a === true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (23)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a === s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (24)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a === m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "'===' over every pair of operand families (25)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = a === a; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; n += n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (2)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; n += s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (3)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; n += true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (4)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; n += m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (5)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; n -= n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (6)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; n -= s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (7)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; n -= true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (8)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; n -= m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (9)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; n %= n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (10)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; n %= s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (11)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; n %= true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (12)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; n %= m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (13)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; n **= n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (14)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; n **= s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (15)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; n **= true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (16)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; n **= m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (17)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; n |= n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (18)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; n |= s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (19)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; n |= true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (20)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; n |= m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (21)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; s += n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (22)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; s += s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (23)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; s += true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (24)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; s += m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (25)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; s -= n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (26)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; s -= s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (27)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; s -= true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (28)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; s -= m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (29)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; s %= n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (30)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; s %= s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (31)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; s %= true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (32)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; s %= m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (33)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; s **= n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (34)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; s **= s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (35)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; s **= true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (36)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; s **= m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (37)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; s |= n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (38)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; s |= s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (39)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; s |= true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (40)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; s |= m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (41)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; m += n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (42)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; m += s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (43)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; m += true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (44)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; m += m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (45)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; m -= n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (46)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; m -= s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (47)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; m -= true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (48)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; m -= m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (49)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; m %= n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (50)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; m %= s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (51)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; m %= true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (52)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; m %= m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (53)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; m **= n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (54)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; m **= s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (55)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; m **= true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (56)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; m **= m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (57)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; m |= n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (58)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; m |= s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (59)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; m |= true; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "compound writes into each slot family (60)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; m |= m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "plain writes into each slot family (and a chained write through a second slot)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; n = n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "plain writes into each slot family (and a chained write through a second slot) (2)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; n = s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "plain writes into each slot family (and a chained write through a second slot) (3)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; n = m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "plain writes into each slot family (and a chained write through a second slot) (4)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; s = n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "plain writes into each slot family (and a chained write through a second slot) (5)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; s = s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "plain writes into each slot family (and a chained write through a second slot) (6)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; s = m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "plain writes into each slot family (and a chained write through a second slot) (7)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; m = n; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "plain writes into each slot family (and a chained write through a second slot) (8)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; m = s; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "plain writes into each slot family (and a chained write through a second slot) (9)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; m = m; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "plain writes into each slot family (and a chained write through a second slot) (10)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var u = 1; n = u = 4; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "plain writes into each slot family (and a chained write through a second slot) (11)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var u; n = u = 4; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "increments of each slot family",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var b = true; n++; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "increments of each slot family (2)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var b = true; m++; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "increments of each slot family (3)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var b = true; s++; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "increments of each slot family (4)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var b = true; b++; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "`??` is refused at select for every left family a planned closure lowers",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = n ?? 1; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "`??` is refused at select for every left family a planned closure lowers (2)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = s ?? 1; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "`??` is refused at select for every left family a planned closure lowers (3)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = m ?? 1; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "`=== null` / `== null` fold exactly where `nullComparisonFolds` says",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; if (n === null) throw "n"; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "`=== null` / `== null` fold exactly where `nullComparisonFolds` says (2)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; if (a == null) throw "n"; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "`=== null` / `== null` fold exactly where `nullComparisonFolds` says (3)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; if (m === null) throw "n"; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "`=== null` / `== null` fold exactly where `nullComparisonFolds` says (4)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; if (m.x == null) throw "n"; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "`=== null` / `== null` fold exactly where `nullComparisonFolds` says (5)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; if (s === null) throw "n"; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "`=== null` / `== null` fold exactly where `nullComparisonFolds` says (6)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var o = { a: 1 }; var p = o; if (p === null) throw "n"; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "a bare `null` lowers exactly where `nullValueAdmissible` admits its consumer",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; null; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "a bare `null` lowers exactly where `nullValueAdmissible` admits its consumer (2)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; void null; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "a bare `null` lowers exactly where `nullValueAdmissible` admits its consumer (3)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; k ? null : 1; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "a bare `null` lowers exactly where `nullValueAdmissible` admits its consumer (4)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; throw (null, m); };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "a bare `null` lowers exactly where `nullValueAdmissible` admits its consumer (5)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; var t = null; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "a bare `null` lowers exactly where `nullValueAdmissible` admits its consumer (6)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; if (null) throw "n"; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "a bare `null` lowers exactly where `nullValueAdmissible` admits its consumer (7)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; throw k ? null : m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "a value `void` (the NaN sentinel for `undefined`) is admitted only where ToNumber reads it",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 3; var s = "3"; var a = [1]; if (void 0 == null) throw "y"; throw "nn"; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      {},
    ],
  ]);
});
