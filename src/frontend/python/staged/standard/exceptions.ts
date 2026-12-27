// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's built-in exceptions, which are names of every module. */
const CLASSES = `
Exception(BaseException) ArithmeticError(Exception) FloatingPointError(ArithmeticError)
OverflowError(ArithmeticError) ZeroDivisionError(ArithmeticError) AssertionError(Exception)
AttributeError(Exception) ImportError(Exception) ModuleNotFoundError(ImportError)
LookupError(Exception) IndexError(LookupError) NameError(Exception) UnboundLocalError(NameError)
RuntimeError(Exception) NotImplementedError(RuntimeError) RecursionError(RuntimeError)
StopIteration(Exception) TypeError(Exception) ValueError(Exception)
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
class KeyError(LookupError):
    def __str__(self):
        return repr(self.args[0]) if len(self.args) == 1 else super().__str__()
`;
