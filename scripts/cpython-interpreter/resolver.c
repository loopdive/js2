// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The guest has one name. Numeric addresses can be parsed independently of reachability.
#include <sys/socket.h>
#include <arpa/inet.h>
#include <errno.h>
#include <netdb.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <unistd.h>

static char hostname[] = "localhost";

int gethostname(char *name, size_t size) {
  if (size < sizeof(hostname)) {
    errno = ENAMETOOLONG;
    return -1;
  }
  memcpy(name, hostname, sizeof(hostname));
  return 0;
}

static int local_name(const char *name) {
  return !strcasecmp(name, hostname) || !strcasecmp(name, "localhost.");
}

static int resolve(const char *node, int flags, struct in_addr *ip) {
  if (node && inet_pton(AF_INET, node, ip) == 1) return 0;
  if (node && ((flags & AI_NUMERICHOST) || !local_name(node)))
    return EAI_NONAME;
  ip->s_addr = htonl(!node && (flags & AI_PASSIVE) ? INADDR_ANY : INADDR_LOOPBACK);
  return 0;
}

int *__h_errno_location(void) {
  static _Thread_local int error;
  return &error;
}

static struct hostent *host(const struct in_addr *address) {
  static struct in_addr ip;
  static char *aliases[] = {NULL}, *addresses[] = {(char *)&ip, NULL};
  static struct hostent entry = {hostname, aliases, AF_INET, sizeof(ip), addresses};
  if (!address || address->s_addr != htonl(INADDR_LOOPBACK)) {
    h_errno = HOST_NOT_FOUND;
    return NULL;
  }
  ip = *address;
  return &entry;
}

struct hostent *gethostbyname(const char *name) {
  struct in_addr address;
  return host(resolve(name, 0, &address) ? NULL : &address);
}

struct hostent *gethostbyaddr(const void *src, socklen_t len, int family) {
  if (family != AF_INET || len != sizeof(struct in_addr)) return host(NULL);
  struct in_addr address;
  memcpy(&address, src, len);
  return host(&address);
}

static const struct {
  const char *name;
  uint16_t port;
} services[] = {{"http", 80}, {"https", 443}, {NULL, 0}};

static int port_number(const char *name, int flags, int type, in_port_t *port) {
  if (!name) return 0;
  if (*name && strspn(name, "0123456789") == strlen(name)) {
    unsigned long number = strtoul(name, NULL, 10);
    if (number > UINT16_MAX) return EAI_SERVICE;
    *port = htons(number);
    return 0;
  }
  if (flags & AI_NUMERICSERV) return EAI_NONAME;
  for (int i = 0; type == SOCK_STREAM && services[i].name; ++i) {
    if (!strcasecmp(name, services[i].name)) {
      *port = htons(services[i].port);
      return 0;
    }
  }
  return EAI_SERVICE;
}

struct answer {
  struct addrinfo result;
  struct sockaddr_in address;
  char name[INET_ADDRSTRLEN];
};

// A C extension can detach and free any sublist of answers.
static struct answer *new_answer(struct sockaddr_in address, int type) {
  struct answer *answer = calloc(1, sizeof(*answer));
  if (answer) {
    answer->address = address;
    answer->result = (struct addrinfo){
      .ai_family = AF_INET, .ai_socktype = type, .ai_protocol = type == SOCK_STREAM ? IPPROTO_TCP : IPPROTO_UDP,
      .ai_addrlen = sizeof(address), .ai_addr = (struct sockaddr *)&answer->address
    };
  }
  return answer;
}

int getaddrinfo(const char *node, const char *service, const struct addrinfo *hints, struct addrinfo **out) {
  if (!node && !service) return EAI_NONAME;
  const int family = hints ? hints->ai_family : AF_UNSPEC;
  const int flags = hints ? hints->ai_flags : 0;
  const int protocol = hints ? hints->ai_protocol : 0;
  int type = hints ? hints->ai_socktype : 0;
  if (family != AF_UNSPEC && family != AF_INET) return EAI_FAMILY;
  if (flags & ~(AI_PASSIVE | AI_CANONNAME | AI_NUMERICHOST | AI_NUMERICSERV | AI_ADDRCONFIG)) return EAI_BADFLAGS;
  const int both = !type && !protocol && (!service || strspn(service, "0123456789") == strlen(service));
  if (!type) type = protocol == IPPROTO_UDP ? SOCK_DGRAM : SOCK_STREAM;
  if (type != SOCK_DGRAM && type != SOCK_STREAM) return EAI_SOCKTYPE;
  int transport = type == SOCK_STREAM ? IPPROTO_TCP : IPPROTO_UDP;
  if (protocol && protocol != transport) return EAI_SERVICE;
  struct sockaddr_in address = {.sin_family = AF_INET};
  int error = resolve(node, flags, &address.sin_addr);
  if (!error) error = port_number(service, flags, type, &address.sin_port);
  if (error) return error;
  struct answer *answer = new_answer(address, type);
  if (!answer) return EAI_MEMORY;
  if (both) {
    struct answer *other = new_answer(address, SOCK_DGRAM);
    if (!other) {
      free(answer);
      return EAI_MEMORY;
    }
    answer->result.ai_next = &other->result;
  }
  if (node && (flags & AI_CANONNAME)) {
    if (local_name(node)) strcpy(answer->name, hostname);
    else inet_ntop(AF_INET, &answer->address.sin_addr, answer->name, sizeof(answer->name));
    answer->result.ai_canonname = answer->name;
  }
  *out = &answer->result;
  return 0;
}

void freeaddrinfo(struct addrinfo *result) {
  while (result) {
    struct addrinfo *next = result->ai_next;
    free(result);
    result = next;
  }
}

int getnameinfo(const struct sockaddr *addr, socklen_t len, char *name, socklen_t size,
                char *service, socklen_t capacity, int flags) {
  if (len < sizeof(struct sockaddr_in) || addr->sa_family != AF_INET) return EAI_FAMILY;
  if (flags & ~(NI_NUMERICHOST | NI_NUMERICSERV | NI_NAMEREQD | NI_NOFQDN | NI_DGRAM)) return EAI_BADFLAGS;
  const struct sockaddr_in *address = (const struct sockaddr_in *)addr;
  if (name && size) {
    if (!(flags & NI_NUMERICHOST) && address->sin_addr.s_addr == htonl(INADDR_LOOPBACK)) {
      if (gethostname(name, size)) return EAI_OVERFLOW;
    } else {
      if (!(flags & NI_NUMERICHOST) && (flags & NI_NAMEREQD)) return EAI_NONAME;
      if (!inet_ntop(AF_INET, &address->sin_addr, name, size)) return EAI_OVERFLOW;
    }
  }
  if (service && capacity) {
    unsigned port = ntohs(address->sin_port);
    if (!(flags & (NI_NUMERICSERV | NI_DGRAM))) {
      for (int i = 0; services[i].name; ++i)
        if (port == services[i].port)
          return (unsigned)snprintf(service, capacity, "%s", services[i].name) >= capacity ? EAI_OVERFLOW : 0;
    }
    if ((unsigned)snprintf(service, capacity, "%u", port) >= capacity) return EAI_OVERFLOW;
  }
  return 0;
}

const char *gai_strerror(int error) {
  switch (error) {
    case EAI_NONAME: return "Name or service not known";
    case EAI_SERVICE: return "Service not supported for socket type";
    case EAI_FAMILY: return "Address family not supported";
    case EAI_SOCKTYPE: return "Socket type not supported";
    case EAI_MEMORY: return "Out of memory";
    case EAI_BADFLAGS: return "Invalid flags";
    case EAI_OVERFLOW: return "Result too large";
    default: return "Unknown address error";
  }
}
