// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ERRNO_TYPES } from "./errno.js";
/** Python's built-in exceptions, which are names of every module. */
const CLASSES = `
GeneratorExit(BaseException) KeyboardInterrupt(BaseException) Exception(BaseException) MemoryError(Exception) ArithmeticError(Exception) FloatingPointError(ArithmeticError)
OverflowError(ArithmeticError) ZeroDivisionError(ArithmeticError) AssertionError(Exception)
ImportError(Exception) ModuleNotFoundError(ImportError)
OSError(Exception) TimeoutError(OSError) BlockingIOError(OSError) ChildProcessError(OSError)
ConnectionError(OSError) BrokenPipeError(ConnectionError) ConnectionAbortedError(ConnectionError)
ConnectionRefusedError(ConnectionError) ConnectionResetError(ConnectionError)
FileExistsError(OSError) InterruptedError(OSError) IsADirectoryError(OSError) ProcessLookupError(OSError)
FileNotFoundError(OSError) NotADirectoryError(OSError) PermissionError(OSError) BufferError(Exception) ReferenceError(Exception) LookupError(Exception) IndexError(LookupError) NameError(Exception) UnboundLocalError(NameError)
SystemError(Exception) RuntimeError(Exception) PythonFinalizationError(RuntimeError) NotImplementedError(RuntimeError) RecursionError(RuntimeError)
EOFError(Exception) StopAsyncIteration(Exception) TypeError(Exception) ValueError(Exception) UnicodeError(ValueError)
Warning(Exception) DeprecationWarning(Warning) FutureWarning(Warning) RuntimeWarning(Warning) UserWarning(Warning)
SyntaxWarning(Warning) PendingDeprecationWarning(Warning) ImportWarning(Warning) ResourceWarning(Warning)
EncodingWarning(Warning) UnicodeWarning(Warning) BytesWarning(Warning)
`;

export const EXCEPTIONS = `
class BaseException:
    # What the class is called with, also where a class of the program has an __init__ of its own.
    args = ()
    __context__ = None
    __cause__ = None
    __suppress_context__ = False

    def __init__(self, *args):
        self.args = args

    __traceback__ = None

    def __setstate__(self, state, /):
        import _staged
        _staged.restore_exception(self, state)

    def with_traceback(self, tb, /):
        if tb is not None:
            from types import TracebackType
            if not isinstance(tb, TracebackType):
                raise TypeError("__traceback__ must be a traceback or None")
        self.__traceback__ = tb
        return self

    def add_note(self, note):
        if not isinstance(note, str):
            raise TypeError("note must be a str")
        self.__dict__.setdefault("__notes__", []).append(note)

    def __str__(self):
        return "" if not self.args else str(self.args[0]) if len(self.args) == 1 else str(self.args)

    def __repr__(self):
        return self.__class__.__name__ + "(" + ", ".join([repr(one) for one in self.args]) + ")"

${CLASSES.trim()
  .split(/\s+/)
  .map((name) =>
    name === "OSError(Exception)"
      ? `def _oserror_deferred(cls):
    # Defer parsing only for a subclass overriding just __init__.
    return cls.__init__ is not OSError.__init__ and cls.__new__ is OSError.__new__

class OSError(Exception):
    errno = strerror = filename = filename2 = None
    def __new__(cls, *args, **kwargs):
        if _oserror_deferred(cls):
            return object.__new__(cls)
        if kwargs: raise TypeError(cls.__name__ + "() takes no keyword arguments")
        if cls is OSError and 2 <= len(args) <= 5 and isinstance(args[0],int):
            cls=_errno_types.get(args[0],cls)
        self=object.__new__(cls)
        _oserror_init(self,args)
        return self

    def __init__(self,*args,**kwargs):
        if _oserror_deferred(type(self)):
            if kwargs: raise TypeError(type(self).__name__ + "() takes no keyword arguments")
            _oserror_init(self,args)

    @property
    def characters_written(self):
        if "_written" not in self.__dict__: raise AttributeError("characters_written")
        return self._written
    @characters_written.setter
    def characters_written(self,n):
        if not isinstance(n,int): raise TypeError("an integer is required")
        self._written=n
    @characters_written.deleter
    def characters_written(self):
        if "_written" not in self.__dict__: raise AttributeError("characters_written")
        del self._written

    def __str__(self):
        if self.errno is None and self.strerror is None: return BaseException.__str__(self)
        msg=f"[Errno {self.errno}] {self.strerror}"
        if self.filename is not None:msg+=f": {self.filename!r}"
        if self.filename2 is not None:msg+=f" -> {self.filename2!r}"
        return msg

def _oserror_init(self,args):
    self.args=args
    if 2 <= len(args) <= 5:
        self.errno,self.strerror=args[:2]
        if len(args)>=3 and args[2] is not None:
            if type(self) is BlockingIOError and isinstance(args[2],int):
                self.characters_written=args[2]
            else:
                self.filename=args[2]
                self.args=args[:2]
                if len(args)==5:self.filename2=args[4]

EnvironmentError=IOError=OSError
`
      : `class ${name}: pass\n`,
  )
  .join("")}
_errno_types={${ERRNO_TYPES}}
class SyntaxError(Exception):
    msg = filename = lineno = offset = text = None
    end_lineno = end_offset = print_file_and_line = _metadata = None

    def __init__(self, *args):
        self.args = args
        if args:
            self.msg = args[0]
        if len(args) != 2:
            return
        details = tuple(args[1])
        size = len(details)
        if not 4 <= size <= 7:
            limit = "at least 4" if size < 4 else "at most 7"
            raise TypeError("function takes " + limit + " arguments (" + str(size) + " given)")
        self.filename, self.lineno, self.offset, self.text = details[:4]
        self.end_lineno, self.end_offset, self._metadata = details[4:] + (None,) * (7 - size)
        if size == 5:
            raise TypeError("end_offset must be provided when end_lineno is provided")

    def __str__(self):
        parts = []
        if isinstance(self.filename, str):
            parts.append(str.rsplit(self.filename, "/", 1)[-1])
        if type(self.lineno) is int:
            # CPython renders an overflow of the target C long as -1.
            line = self.lineno if -2147483648 <= self.lineno <= 2147483647 else -1
            parts.append("line " + str(line))
        return str(self.msg) + (" (" + ", ".join(parts) + ")" if parts else "")

class IndentationError(SyntaxError): pass
class TabError(IndentationError): pass

class BaseExceptionGroup(BaseException):
    def __new__(cls, *args):
        if len(args) != 2:
            raise TypeError("BaseExceptionGroup.__new__() takes exactly 2 arguments (" + str(len(args)) + " given)")
        message, exceptions = args
        if not isinstance(message, str):
            raise TypeError("BaseExceptionGroup.__new__() argument 1 must be str, not " + type(message).__name__)
        if not isinstance(exceptions, (list, tuple, str, range)) and (isinstance(exceptions, (dict, set)) or not hasattr(exceptions, '__getitem__')):
            raise TypeError("second argument (exceptions) must be a sequence")
        items = tuple(exceptions)
        if not items:
            raise ValueError("second argument (exceptions) must be a non-empty sequence")
        ordinary = True
        for index, exc in enumerate(items):
            if not isinstance(exc, BaseException):
                raise ValueError("Item " + str(index) + " of second argument (exceptions) is not an exception")
            if not isinstance(exc, Exception):
                ordinary = False
        if ordinary and cls is BaseExceptionGroup:
            cls = ExceptionGroup
        if not ordinary and issubclass(cls, Exception):
            if cls is ExceptionGroup:
                raise TypeError("Cannot nest BaseExceptions in an ExceptionGroup")
            raise TypeError("Cannot nest BaseExceptions in '" + cls.__name__ + "'")
        obj = object.__new__(cls)
        obj._message = message
        obj._exceptions = items
        return obj

    @property
    def message(self):
        return self._message

    @property
    def exceptions(self):
        return self._exceptions

    def __str__(self):
        n = len(self.exceptions)
        return self.message + " (" + str(n) + (" sub-exception)" if n == 1 else " sub-exceptions)")

    def derive(self, exceptions, /):
        return BaseExceptionGroup(self.message, exceptions)

    def _portion(self, items):
        if not items:
            return None
        result = self.derive(items)
        result.__cause__ = self.__cause__
        result.__context__ = self.__context__
        result.__suppress_context__ = self.__suppress_context__
        if "__notes__" in self.__dict__:
            result.__notes__ = list(self.__notes__)
        return result

    def split(self, condition, /):
        if isinstance(condition, (type, tuple)):
            types = condition if isinstance(condition, tuple) else (condition,)
            for cls in types:
                if not isinstance(cls, type) or not issubclass(cls, BaseException):
                    raise TypeError("expected a function, exception type or tuple of exception types")
            test = lambda e: isinstance(e, condition)
        elif callable(condition):
            test = condition
        else:
            raise TypeError("expected a function, exception type or tuple of exception types")
        if test(self):
            return self, None
        matched = []
        rest = []
        for child in self.exceptions:
            if isinstance(child, BaseExceptionGroup):
                left, right = child.split(condition)
                if left is not None:
                    matched.append(left)
                if right is not None:
                    rest.append(right)
            elif test(child):
                matched.append(child)
            else:
                rest.append(child)
        return self._portion(matched), self._portion(rest)

    def subgroup(self, condition, /):
        return self.split(condition)[0]

class ExceptionGroup(BaseExceptionGroup, Exception):
    pass

class AttributeError(Exception):
    name = obj = None
    def __init__(self, *args, name=None, obj=None):
        self.args = args
        self.name = name
        self.obj = obj

class SystemExit(BaseException):
    code = None
    def __init__(self, *args):
        self.args = args
        if args:
            self.code = args[0] if len(args) == 1 else args

class StopIteration(Exception):
    def __init__(self, *args):
        self.args = args
        self.value = args[0] if args else None

def _unicode_range(start, end, reason, arg):
    for index in (start, end):
        if not isinstance(index, int):
            raise TypeError("'" + type(index).__name__ + "' object cannot be interpreted as an integer")
    if not isinstance(reason, str):
        raise TypeError("argument " + str(arg) + " must be str, not " + type(reason).__name__)

class UnicodeTranslateError(UnicodeError):
    encoding = None
    def __init__(self, object, start, end, reason, /):
        if not isinstance(object, str):
            raise TypeError("argument 1 must be str, not " + type(object).__name__)
        _unicode_range(start, end, reason, 4)
        self.object, self.start, self.end, self.reason = object, start, end, reason

    def __str__(self):
        from _codecs import _error_message
        return _error_message(None, self.object, self.start, self.end, str(self.reason))

class UnicodeEncodeError(UnicodeError):
    def __init__(self, encoding, object, start, end, reason):
        if not isinstance(encoding, str):
            raise TypeError("argument 1 must be str, not " + type(encoding).__name__)
        if isinstance(self, UnicodeDecodeError):
            if not isinstance(object, bytes):
                raise TypeError("a bytes-like object is required, not '" + type(object).__name__ + "'")
        elif not isinstance(object, str):
            raise TypeError("argument 2 must be str, not " + type(object).__name__)
        _unicode_range(start, end, reason, 5)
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
