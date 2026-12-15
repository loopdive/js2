// The same shape as acorn's tokenizer: a constructor function, prototype methods, a table of token types.
var TokenType = function TokenType(label, beforeExpr) {
  this.label = label;
  this.beforeExpr = !!beforeExpr;
};
var types = {
  num: new TokenType("num", false),
  name: new TokenType("name", false),
  comma: new TokenType(",", true),
  plus: new TokenType("+", true),
  parenL: new TokenType("(", true),
  parenR: new TokenType(")", false),
  eof: new TokenType("eof", false),
};
var Lexer = function Lexer(input) {
  this.input = String(input);
  this.pos = 0;
  this.type = types.eof;
  this.start = 0;
  this.end = 0;
  this.value = null;
  this.exprAllowed = true;
  this.names = 0;
  this.nums = 0;
  this.sum = 0;
};
var pp = Lexer.prototype;
pp.skipSpace = function () {
  while (this.pos < this.input.length) {
    var ch = this.input.charCodeAt(this.pos);
    if (ch === 32 || ch === 10 || ch === 9) ++this.pos;
    else break;
  }
};
pp.finishToken = function (type, val) {
  this.end = this.pos;
  this.type = type;
  this.value = val;
  this.exprAllowed = type.beforeExpr;
};
pp.readWord = function () {
  var start = this.pos;
  while (this.pos < this.input.length) {
    var ch = this.input.charCodeAt(this.pos);
    if ((ch >= 97 && ch <= 122) || (ch >= 65 && ch <= 90) || ch === 95 || (ch >= 48 && ch <= 57)) ++this.pos;
    else break;
  }
  return this.finishToken(types.name, this.input.slice(start, this.pos));
};
pp.readNumber = function () {
  var total = 0;
  while (this.pos < this.input.length) {
    var ch = this.input.charCodeAt(this.pos);
    if (ch >= 48 && ch <= 57) {
      total = total * 10 + (ch - 48);
      ++this.pos;
    } else break;
  }
  return this.finishToken(types.num, total);
};
pp.nextToken = function () {
  this.skipSpace();
  this.start = this.pos;
  if (this.pos >= this.input.length) return this.finishToken(types.eof, null);
  var ch = this.input.charCodeAt(this.pos);
  if (ch >= 48 && ch <= 57) return this.readNumber();
  if ((ch >= 97 && ch <= 122) || (ch >= 65 && ch <= 90) || ch === 95) return this.readWord();
  ++this.pos;
  if (ch === 44) return this.finishToken(types.comma, null);
  if (ch === 43) return this.finishToken(types.plus, null);
  if (ch === 40) return this.finishToken(types.parenL, null);
  return this.finishToken(types.parenR, null);
};
pp.eat = function (type) {
  if (this.type === type) {
    this.nextToken();
    return true;
  }
  return false;
};
pp.run = function () {
  this.nextToken();
  while (this.type !== types.eof) {
    if (this.type === types.name) {
      this.names = this.names + 1;
      this.sum = (this.sum + this.value.length) | 0;
      this.nextToken();
    } else if (this.type === types.num) {
      this.nums = this.nums + 1;
      this.sum = (this.sum + this.value) | 0;
      this.nextToken();
    } else if (!this.eat(types.comma) && !this.eat(types.plus) && !this.eat(types.parenL)) {
      this.nextToken();
    }
  }
  return this.names * 1000003 + this.nums * 7 + this.sum;
};
function lex(text) {
  return new Lexer(text).run();
}
export { lex };
