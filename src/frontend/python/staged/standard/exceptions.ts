// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's built-in exceptions, which are names of every module. */
const CLASSES = `
Exception(BaseException) ArithmeticError(Exception) FloatingPointError(ArithmeticError)
OverflowError(ArithmeticError) ZeroDivisionError(ArithmeticError) AssertionError(Exception)
AttributeError(Exception) ImportError(Exception) ModuleNotFoundError(ImportError)
BufferError(Exception) LookupError(Exception) IndexError(LookupError) NameError(Exception) UnboundLocalError(NameError)
SystemError(Exception) RuntimeError(Exception) NotImplementedError(RuntimeError) RecursionError(RuntimeError)
StopIteration(Exception) TypeError(Exception) ValueError(Exception) UnicodeError(ValueError)
Warning(Exception) DeprecationWarning(Warning) FutureWarning(Warning) RuntimeWarning(Warning) UserWarning(Warning)
`;

export const EXCEPTIONS = `
class BaseException:
    # What the class is called with, also where a class of the program has an __init__ of its own.
    args = ()

    def __init__(self, *args):
        self.args = args

    def __str__(self):
        return "" if not self.args else str(self.args[0]) if len(self.args) == 1 else str(self.args)

    def __repr__(self):
        return self.__class__.__name__ + "(" + ", ".join([repr(one) for one in self.args]) + ")"

${CLASSES.trim()
  .split(/\s+/)
  .map((name) => `class ${name}: pass\n`)
  .join("")}
class UnicodeEncodeError(UnicodeError):
    def __init__(self, encoding, object, start, end, reason):
        if not isinstance(encoding, str):
            raise TypeError("argument 1 must be str, not " + type(encoding).__name__)
        if isinstance(self, UnicodeDecodeError):
            if not isinstance(object, bytes):
                raise TypeError("a bytes-like object is required, not '" + type(object).__name__ + "'")
        elif not isinstance(object, str):
            raise TypeError("argument 2 must be str, not " + type(object).__name__)
        for index in (start, end):
            if not isinstance(index, int):
                raise TypeError("'" + type(index).__name__ + "' object cannot be interpreted as an integer")
        if not isinstance(reason, str):
            raise TypeError("argument 5 must be str, not " + type(reason).__name__)
        self.encoding, self.object, self.start, self.end, self.reason = encoding, object, start, end, reason

    def __str__(self):
        from _codecs import _error_message
        return _error_message(self.encoding, self.object, self.start, self.end, self.reason)

class UnicodeDecodeError(UnicodeError):
    __init__ = UnicodeEncodeError.__init__
    __str__ = UnicodeEncodeError.__str__

class KeyError(LookupError):
    def __str__(self):
        return repr(self.args[0]) if len(self.args) == 1 else super().__str__()
`;
