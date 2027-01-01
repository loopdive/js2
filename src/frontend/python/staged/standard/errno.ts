// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** CPython 3.14.6 on wasm32-wasi, including its preferred spelling of each alias. */
const names = `E2BIG EACCES EADDRINUSE EADDRNOTAVAIL EAFNOSUPPORT EAGAIN EALREADY EBADF EBADMSG EBUSY ECANCELED
ECHILD ECONNABORTED ECONNREFUSED ECONNRESET EDEADLK EDESTADDRREQ EDOM EDQUOT EEXIST EFAULT
EFBIG EHOSTUNREACH EIDRM EILSEQ EINPROGRESS EINTR EINVAL EIO EISCONN EISDIR ELOOP EMFILE EMLINK
EMSGSIZE EMULTIHOP ENAMETOOLONG ENETDOWN ENETRESET ENETUNREACH ENFILE ENOBUFS ENODEV ENOENT
ENOEXEC ENOLCK ENOLINK ENOMEM ENOMSG ENOPROTOOPT ENOSPC ENOSYS ENOTCONN ENOTDIR ENOTEMPTY
ENOTRECOVERABLE ENOTSOCK ENOTSUP ENOTTY ENXIO EOVERFLOW EOWNERDEAD EPERM ESHUTDOWN EPROTO
EPROTONOSUPPORT EPROTOTYPE ERANGE EROFS ESPIPE ESRCH ESTALE ETIMEDOUT ETXTBSY EXDEV ENOTCAPABLE`.split(/\s+/);
export const ERRNO =
  names.map((name, i) => name + " = " + (i + 1)).join("\n") +
  `
EOPNOTSUPP = 58
EPIPE = 64
EWOULDBLOCK = 6
errorcode = {${names.map((name, i) => `${i + 1}: '${name}'`).join(", ")}}
`;

// CPython Objects/exceptions.c, excluding Windows-only codes. Resolve
// names against the guest errno table instead of the host platform.
const subclasses: Record<string, string> = {
  BlockingIOError: "EAGAIN EALREADY EINPROGRESS",
  BrokenPipeError: "ESHUTDOWN",
  ChildProcessError: "ECHILD",
  ConnectionAbortedError: "ECONNABORTED",
  ConnectionRefusedError: "ECONNREFUSED",
  ConnectionResetError: "ECONNRESET",
  FileExistsError: "EEXIST",
  FileNotFoundError: "ENOENT",
  IsADirectoryError: "EISDIR",
  NotADirectoryError: "ENOTDIR",
  InterruptedError: "EINTR",
  PermissionError: "EACCES EPERM ENOTCAPABLE",
  ProcessLookupError: "ESRCH",
  TimeoutError: "ETIMEDOUT",
};
export const ERRNO_TYPES = Object.entries(subclasses)
  .flatMap(([cls, codes]) =>
    codes.split(" ").map((code) => {
      const n = names.indexOf(code) + 1;
      if (!n) throw new Error("Missing guest errno " + code);
      return n + ":" + cls;
    }),
  )
  .join(",");

/** os.strerror(0..76) in the pinned wasm32-wasi guest. */
export const STRERROR = [
  "Success",
  "Argument list too long",
  "Permission denied",
  "Address in use",
  "Address not available",
  "Address family not supported by protocol",
  "Resource temporarily unavailable",
  "Operation already in progress",
  "Bad file descriptor",
  "Bad message",
  "Resource busy",
  "Operation canceled",
  "No child process",
  "Connection aborted",
  "Connection refused",
  "Connection reset by peer",
  "Resource deadlock would occur",
  "Destination address required",
  "Domain error",
  "Quota exceeded",
  "File exists",
  "Bad address",
  "File too large",
  "Host is unreachable",
  "Identifier removed",
  "Illegal byte sequence",
  "Operation in progress",
  "Interrupted system call",
  "Invalid argument",
  "I/O error",
  "Socket is connected",
  "Is a directory",
  "Symbolic link loop",
  "No file descriptors available",
  "Too many links",
  "Message too large",
  "Multihop attempted",
  "Filename too long",
  "Network is down",
  "Connection reset by network",
  "Network unreachable",
  "Too many open files in system",
  "No buffer space available",
  "No such device",
  "No such file or directory",
  "Exec format error",
  "No locks available",
  "Link has been severed",
  "Out of memory",
  "No message of desired type",
  "Protocol not available",
  "No space left on device",
  "Function not implemented",
  "Socket not connected",
  "Not a directory",
  "Directory not empty",
  "State not recoverable",
  "Not a socket",
  "Not supported",
  "Not a tty",
  "No such device or address",
  "Value too large for data type",
  "Previous owner died",
  "Operation not permitted",
  "Broken pipe",
  "Protocol error",
  "Protocol not supported",
  "Protocol wrong type for socket",
  "Result not representable",
  "Read-only file system",
  "Invalid seek",
  "No such process",
  "Stale file handle",
  "Operation timed out",
  "Text file busy",
  "Cross-device link",
  "Capabilities insufficient",
];
