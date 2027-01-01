// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** CPython 3.14 passes five fields to sys.unraisablehook. The exception
 * traceback starts in the failing callback, below this dispatch frame. */
export const UNRAISABLE = `
class UnraisableHookArgs(tuple):
    __slots__=()
    @property
    def exc_type(self): return self[0]
    @property
    def exc_value(self): return self[1]
    @property
    def exc_traceback(self): return self[2]
    @property
    def err_msg(self): return self[3]
    @property
    def object(self): return self[4]

def unraisablehook(args, /):
    if stderr is None: return
    if args.err_msg: print(args.err_msg + ":",file=stderr)
    excepthook(args.exc_type,args.exc_value,args.exc_traceback)
__unraisablehook__ = unraisablehook

def _finalize(fn,obj):
    try:
        fn(obj)
    except BaseException as error:
        tb=error.__traceback__
        if tb is not None: tb=tb.tb_next
        error.__traceback__=tb
        name=getattr(fn,"__qualname__",type(fn).__name__)
        message="Exception ignored while calling deallocator <function " + name + " at " + hex(id(fn)) + ">"
        args=UnraisableHookArgs((type(error),error,tb,message,None))
        try:
            hook=unraisablehook if unraisablehook is not None else __unraisablehook__
            hook(args)
        except BaseException as hook_error:
            __unraisablehook__(UnraisableHookArgs((type(hook_error),hook_error,
                hook_error.__traceback__,"Exception ignored in sys.unraisablehook",hook)))
`;
