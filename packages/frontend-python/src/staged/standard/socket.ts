// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { LOOPBACK } from "./loopback.js";
import { SOCKET_CONSTANTS } from "./socket-constants.js";

export const SOCKET_CORE = `
import _staged
import posix as _os
import errno as _errno
${SOCKET_CONSTANTS}
has_ipv6=False
error=OSError
timeout=TimeoutError
class gaierror(OSError): pass
class herror(OSError): pass
close=_os.close
dup=_os.dup

def _resolve(host,port,family=0,kind=0,proto=0,flags=0,op=0):
    if isinstance(host,bytes): host=host.decode("ascii")
    if isinstance(port,bytes): port=port.decode("ascii")
    if isinstance(port,int): port=str(port)
    if host is not None and not isinstance(host,str): raise TypeError("host must be a string or None")
    if port is not None and not isinstance(port,str): raise OSError("Int or String expected")
    result=_staged.resolve_address(op,host,port,int(family),int(kind),int(proto),int(flags))
    if result[0]: raise gaierror(result[0],result[1])
    return result

def getaddrinfo(host,port,family=0,type=0,proto=0,flags=0,/):
    _,name,_,ip,kind,protocol,number,both=_resolve(host,port,family,type,proto,flags)
    answers=[(AF_INET,kind,protocol,name,(ip,number))]
    if both: answers.append((AF_INET,SOCK_DGRAM,IPPROTO_UDP,"",(ip,number)))
    return answers

def getnameinfo(sockaddr,flags,/):
    host,port=sockaddr
    return _resolve(host,port,AF_INET,SOCK_DGRAM,0,flags,1)[1:3]

def gethostname(): return "localhost"
def gethostbyname(host,/):
    if host in ("",b""): return "0.0.0.0"
    if host in ("<broadcast>",b"<broadcast>"): return "255.255.255.255"
    return _resolve(host,None)[3]

def gethostbyaddr(host,/):
    ip=gethostbyname(host)
    if ip!="127.0.0.1": raise herror(1,"host not found")
    return gethostname(),[],[ip]
gethostbyname_ex=gethostbyaddr

def _packed(ip,op,name):
    if not isinstance(ip,str): raise TypeError("expected str")
    try: address=_resolve(ip,None,AF_INET,SOCK_STREAM,0,AI_NUMERICHOST,op)[3]
    except gaierror: raise OSError("illegal IP address string passed to "+name) from None
    return bytes([int(x) for x in address.split(".")])

def inet_aton(ip_addr,/): return _packed(ip_addr,2,"inet_aton")
def inet_ntoa(packed_ip,/):
    data=bytes(memoryview(packed_ip))
    if len(data)!=4: raise OSError("packed IP wrong length for inet_ntoa")
    return ".".join([str(n) for n in data])

def inet_pton(family,ip,/):
    if family==AF_INET6: raise OSError("can't use AF_INET6, IPv6 is disabled")
    if family!=AF_INET: _os._failure(OSError,_errno.EAFNOSUPPORT)
    return _packed(ip,0,"inet_pton")

def inet_ntop(family,packed,/):
    if family!=AF_INET: raise ValueError(f"unknown address family {family}")
    if len(packed)!=4: raise ValueError("invalid length of packed IP address string")
    return inet_ntoa(packed)

def _swap(number,width):
    if not isinstance(number,int): raise TypeError("an integer is required")
    if number<0: raise ValueError("Cannot convert negative int")
    if number>=1<<(8*width): raise OverflowError(f"Python int too large for C uint{8*width}_t")
    return int.from_bytes(number.to_bytes(width,"little"),"big")
def htons(integer,/): return _swap(integer,2)
def htonl(integer,/): return _swap(integer,4)
ntohs=htons
ntohl=htonl

${LOOPBACK}

_default=None
def _seconds(value):
    if value is None: return None
    if not isinstance(value,(int,float)): raise TypeError("a float is required")
    if value<0: raise ValueError("Timeout value out of range")
    if value!=value: raise ValueError("Invalid value NaN (not a number)")
    if value>9223372036: raise OverflowError("timestamp out of range for platform time_t")
    return float(value)
def setdefaulttimeout(value,/):
    global _default
    _default=_seconds(value)
def getdefaulttimeout(): return _default

def _entry(fd):
    entry=_os._descriptor(fd)
    if not isinstance(entry,_Endpoint): _fail(_errno.ENOTSOCK)
    return entry

def _protocol(kind): return IPPROTO_TCP if kind==SOCK_STREAM else IPPROTO_UDP

class socket:
    __slots__=("_fd","_family","_type","_proto","_timeout")
    def __init__(self,family=-1,type=-1,proto=-1,fileno=None):
        family,type,proto=int(family),int(type),int(proto)
        if fileno is None:
            if family==-1: family=AF_INET
            if type==-1: type=SOCK_STREAM
            if proto==-1: proto=0
            if family!=AF_INET: _fail(_errno.EAFNOSUPPORT)
            kind=type & ~(SOCK_CLOEXEC|SOCK_NONBLOCK)
            if kind not in (SOCK_STREAM,SOCK_DGRAM) or proto not in (0,_protocol(kind)): _fail(_errno.EPROTONOSUPPORT)
            entry=_Endpoint(kind)
            fileno=_os._allocate(entry)
        else:
            if fileno<0: raise ValueError("negative file descriptor")
            entry=_entry(fileno)
            if family==-1: family=AF_INET
            if type==-1: type=entry.kind
            if proto==-1: proto=_protocol(entry.kind)
        self._family=family
        self._type=type & ~(SOCK_CLOEXEC|SOCK_NONBLOCK)
        self._proto=proto
        self._fd=fileno
        self._timeout=0.0 if type & SOCK_NONBLOCK else _default
        if self._timeout is not None: entry.blocking=False

    @property
    def family(self): return self._family
    @property
    def type(self): return self._type
    @property
    def proto(self): return self._proto
    @property
    def timeout(self): return self._timeout
    def fileno(self): return self._fd
    def close(self):
        fd=self._fd
        self._fd=-1
        if fd!=-1: _os.close(fd)
    def detach(self):
        fd=self._fd
        self._fd=-1
        return fd
    def gettimeout(self): return self._timeout
    def getblocking(self): return self._timeout!=0
    def setblocking(self,flag,/): self.settimeout(None if flag else 0)
    def settimeout(self,value,/):
        seconds=_seconds(value)
        _entry(self._fd).blocking=seconds is None
        self._timeout=seconds

    def getsockname(self): return _entry(self._fd).local
    def getpeername(self):
        entry=_entry(self._fd)
        if not entry.remote or (entry.incoming and entry.incoming.reset): _fail(_errno.ENOTCONN)
        return entry.remote
    def bind(self,address,/): _entry(self._fd).bind(_address(address,True))
    def listen(self,backlog=SOMAXCONN,/):
        entry=_entry(self._fd)
        if entry.kind!=SOCK_STREAM: _fail(_errno.EOPNOTSUPP)
        if entry.remote: _fail(_errno.EINVAL)
        if not entry.local[1]: entry.bind(entry.local)
        entry.backlog=min(SOMAXCONN,max(1,backlog))

    def connect(self,address,/): _entry(self._fd).connect(_address(address))
    def connect_ex(self,address,/):
        try: self.connect(address)
        except gaierror: raise
        except OSError as exc: return exc.errno
        return 0
    def _accept(self):
        entry=_entry(self._fd)
        if not entry.backlog: _fail(_errno.EINVAL)
        if not entry.pending:
            if self._timeout: raise TimeoutError("timed out")
            _os._would_block(entry.blocking)
        peer=entry.pending[0]
        fd=_os._allocate(peer)
        entry.pending.pop(0)
        return fd,peer.remote

    def shutdown(self,how,/):
        entry=_entry(self._fd)
        if entry.kind!=SOCK_STREAM: _fail(_errno.ENOTSUP)
        if how not in (SHUT_RD,SHUT_WR,SHUT_RDWR): _fail(_errno.EINVAL)
        if not entry.remote: _fail(_errno.ENOTCONN)
        entry.shutdown(how)

    def send(self,data,flags=0,/):
        if flags: _fail(_errno.EINVAL)
        try: return _entry(self._fd).write(bytes(memoryview(data)))
        except BlockingIOError:
            if self._timeout: raise TimeoutError("timed out") from None
            raise
    def sendall(self,data,flags=0,/):
        data=bytes(memoryview(data))
        count=self.send(data,flags)
        while count<len(data): count+=self.send(data[count:],flags)
    def sendto(self,data,*args):
        if len(args)==1: flags,address=0,args[0]
        elif len(args)==2: flags,address=args
        else: raise TypeError("sendto() takes 2 or 3 arguments")
        if flags: _fail(_errno.EINVAL)
        return _entry(self._fd).write(bytes(memoryview(data)),_address(address))

    def recvfrom(self,bufsize,flags=0,/):
        if bufsize<0: raise ValueError("negative buffersize in recvfrom")
        try: return _entry(self._fd).receive(bufsize,flags)
        except BlockingIOError:
            if self._timeout: raise TimeoutError("timed out") from None
            raise
    def recv(self,bufsize,flags=0,/):
        if bufsize<0: raise ValueError("negative buffersize in recv")
        if not bufsize: return b""
        return self.recvfrom(bufsize,flags)[0]
    def recvfrom_into(self,buffer,nbytes=0,flags=0):
        with memoryview(buffer) as view:
            if view.readonly: raise TypeError("a writable bytes-like object is required")
            if nbytes<0 or nbytes>view.nbytes: raise ValueError("invalid buffer size")
            data,source=self.recvfrom(nbytes or view.nbytes,flags)
            view[:len(data)]=data
            return len(data),source
    def recv_into(self,buffer,nbytes=0,flags=0):
        return self.recvfrom_into(buffer,nbytes,flags)[0]

    def getsockopt(self,level,optname,buflen=0,/):
        entry=_entry(self._fd)
        if level!=SOL_SOCKET: _fail(_errno.ENOPROTOOPT)
        if buflen<0 or buflen>1024: raise OSError("getsockopt buflen out of range")
        if optname==SO_TYPE: value=entry.kind
        elif optname==SO_DOMAIN: value=AF_INET
        elif optname==SO_PROTOCOL: value=_protocol(entry.kind)
        elif optname==SO_ACCEPTCONN: value=int(bool(entry.backlog))
        elif optname==SO_REUSEADDR: value=entry.reuse
        elif optname==SO_LINGER:
            if buflen: return entry.linger[:buflen]
            value=int.from_bytes(entry.linger[:4],"little",signed=True)
        elif optname==SO_ERROR:
            value=0
            if entry.incoming and entry.incoming.reset:
                value=_errno.ECONNRESET
                entry.incoming.reset=False
        else: _fail(_errno.ENOPROTOOPT)
        return value.to_bytes(4,"little",signed=True)[:buflen] if buflen else value

    def setsockopt(self,level,optname,value,/):
        entry=_entry(self._fd)
        if level!=SOL_SOCKET or optname not in (SO_REUSEADDR,SO_LINGER): _fail(_errno.ENOPROTOOPT)
        data=value.to_bytes(4,"little",signed=True) if isinstance(value,int) else bytes(memoryview(value))
        if optname==SO_REUSEADDR:
            if len(data)<4: _fail(_errno.EINVAL)
            entry.reuse=int(any(data[:4]))
        else:
            if len(data)<8: _fail(_errno.EINVAL)
            entry.linger=data[:8]

SocketType=socket
`;
