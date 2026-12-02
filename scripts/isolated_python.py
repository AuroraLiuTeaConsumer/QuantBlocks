"""Start one detached Python job. Load the runtime before locking down system calls."""
import contextlib
import datetime
import errno
import json
import math
import os
import resource
import runpy
import statistics
import sys
import seccomp

runner = {"strategy": "strategy_runner.py", "research": "research_runner.py"}[sys.argv[1]]
main = runpy.run_path(os.path.join(os.path.dirname(__file__), runner))["main"]
resource.setrlimit(resource.RLIMIT_CPU, (25, 26))
resource.setrlimit(resource.RLIMIT_AS, (512 * 1024**2, 512 * 1024**2))
resource.setrlimit(resource.RLIMIT_FSIZE, (64 * 1024**2, 64 * 1024**2))
resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
# Inputs and outputs are inherited file descriptors. Deny opening paths, sockets,
# subprocess creation, signalling other processes and changing the filter.
policy = seccomp.SyscallFilter(defaction=seccomp.ERRNO(errno.EPERM))
for name in ("read","write","close","fstat","lseek","brk","mmap","munmap","mremap",
             "mprotect","madvise","clock_gettime","gettimeofday","futex","getpid",
             "gettid","rt_sigaction","rt_sigprocmask","rt_sigreturn","exit","exit_group"):
    policy.add_rule(seccomp.ALLOW, name)
policy.load()
main()
