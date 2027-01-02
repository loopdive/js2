// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** CPython 3.14.6 on WASI. SIG_IGN is the guest ABI's integer handler
 * token. The handler table is per evaluation and never changes host signals. */
export const SIGNAL = `
NSIG = 65
SIGABRT = 6
SIGALRM = 14
SIGBUS = 7
SIGCHLD = 17
SIGCONT = 18
SIGFPE = 8
SIGHUP = 1
SIGILL = 4
SIGINT = 2
SIGIO = 29
SIGIOT = 6
SIGKILL = 9
SIGPIPE = 13
SIGPOLL = 29
SIGPROF = 27
SIGPWR = 30
SIGQUIT = 3
SIGSEGV = 11
SIGSTKFLT = 16
SIGSTOP = 19
SIGSYS = 31
SIGTERM = 15
SIGTRAP = 5
SIGTSTP = 20
SIGTTIN = 21
SIGTTOU = 22
SIGURG = 23
SIGUSR1 = 10
SIGUSR2 = 12
SIGVTALRM = 26
SIGWINCH = 28
SIGXCPU = 24
SIGXFSZ = 25
SIG_DFL = 0
SIG_IGN = 5976

_descriptions = (
    "Hangup", "Interrupt", "Quit", "Illegal instruction",
    "Trace/breakpoint trap", "Aborted", "Bus error", "Arithmetic exception",
    "Killed", "User defined signal 1", "Segmentation fault", "User defined signal 2",
    "Broken pipe", "Alarm clock", "Terminated", "Stack fault",
    "Child process status", "Continued", "Stopped (signal)", "Stopped",
    "Stopped (tty input)", "Stopped (tty output)", "Urgent I/O condition", "CPU time limit exceeded",
    "File size limit exceeded", "Virtual timer expired", "Profiling timer expired", "Window changed",
    "I/O possible", "Power failure", "Bad system call",
)

def default_int_handler(signalnum, frame, /):
    """The default handler for SIGINT installed by Python.

It raises KeyboardInterrupt."""
    raise KeyboardInterrupt


_handlers = {SIGINT: default_int_handler, SIGKILL: None, SIGSTOP: None}


def _number(signum):
    if not isinstance(signum, int):
        raise TypeError("expected an integer")
    if not 0 < signum < NSIG:
        raise ValueError("signal number out of range")
    return signum


def strsignal(signalnum, /):
    n = _number(signalnum)
    if n > len(_descriptions):
        return "RT" + str(n)
    return _descriptions[n-1]


def getsignal(signalnum, /):
    """Return the current action for the given signal."""
    return _handlers.get(_number(signalnum), SIG_DFL)


def signal(signalnum, handler, /):
    """Set the action for the given signal and return its previous action."""
    old = getsignal(signalnum)
    if not callable(handler) and handler not in (SIG_DFL, SIG_IGN):
        raise TypeError("signal handler must be signal.SIG_IGN, signal.SIG_DFL, or a callable object")
    if old is None:
        raise OSError(28, "Invalid argument")
    _handlers[signalnum] = handler
    return old
`;
