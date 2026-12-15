// The same tokenizer with every value typed and the lexer object replaced by number globals:
// roughly what a compiler that knew every kind and every field could reduce the untyped source to.
let pos: number = 0;
let ttype: number = 6;
let start: number = 0;
let end: number = 0;
let numValue: number = 0;
let strLength: number = 0;
let exprAllowed: number = 1;
let names: number = 0;
let nums: number = 0;
let sum: number = 0;
function skipSpace(input: string): void {
  while (pos < input.length) {
    const ch: number = +input.charCodeAt(pos);
    if (ch === 32 || ch === 10 || ch === 9) ++pos;
    else break;
  }
}
function finishToken(type: number, num: number, len: number): void {
  end = pos;
  ttype = type;
  numValue = num;
  strLength = len;
  exprAllowed = type === 2 || type === 3 || type === 4 ? 1 : 0;
}
function readWord(input: string): void {
  const from: number = pos;
  while (pos < input.length) {
    const ch: number = +input.charCodeAt(pos);
    if ((ch >= 97 && ch <= 122) || (ch >= 65 && ch <= 90) || ch === 95 || (ch >= 48 && ch <= 57)) ++pos;
    else break;
  }
  const word = input.slice(from, pos);
  finishToken(1, 0, +word.length);
}
function readNumber(input: string): void {
  let total: number = 0;
  while (pos < input.length) {
    const ch: number = +input.charCodeAt(pos);
    if (ch >= 48 && ch <= 57) {
      total = total * 10 + (ch - 48);
      ++pos;
    } else break;
  }
  finishToken(0, total, 0);
}
function nextToken(input: string): void {
  skipSpace(input);
  start = pos;
  if (pos >= input.length) return finishToken(6, 0, 0);
  const ch: number = +input.charCodeAt(pos);
  if (ch >= 48 && ch <= 57) return readNumber(input);
  if ((ch >= 97 && ch <= 122) || (ch >= 65 && ch <= 90) || ch === 95) return readWord(input);
  ++pos;
  if (ch === 44) return finishToken(2, 0, 0);
  if (ch === 43) return finishToken(3, 0, 0);
  if (ch === 40) return finishToken(4, 0, 0);
  return finishToken(5, 0, 0);
}
function eat(input: string, type: number): boolean {
  if (ttype === type) {
    nextToken(input);
    return true;
  }
  return false;
}
function lex(input: string): number {
  pos = 0;
  names = 0;
  nums = 0;
  sum = 0;
  nextToken(input);
  while (ttype !== 6) {
    if (ttype === 1) {
      names = names + 1;
      sum = (sum + strLength) | 0;
      nextToken(input);
    } else if (ttype === 0) {
      nums = nums + 1;
      sum = (sum + numValue) | 0;
      nextToken(input);
    } else if (!eat(input, 2) && !eat(input, 3) && !eat(input, 4)) {
      nextToken(input);
    }
  }
  return names * 1000003 + nums * 7 + sum;
}
