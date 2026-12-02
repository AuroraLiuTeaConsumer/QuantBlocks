"""One bounded job at a time on a container-private Unix socket."""
import os
import socketserver
import subprocess
import sys
import tempfile

SOCKET = "/run/qb/python.sock"
MAX = 64 * 1024**2


class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        self.connection.settimeout(35)
        header = self.rfile.readline(64).decode().strip().split()
        if len(header) != 2 or header[0] not in ("research", "strategy"):
            return
        length = int(header[1])
        if not 0 < length <= MAX:
            return
        payload = self.rfile.read(length)
        if len(payload) != length:
            return
        with tempfile.TemporaryFile() as out:
            job = subprocess.run([sys.executable, "-I", "/app/scripts/isolated_python.py", header[0]],
                                 input=payload, stdout=out, stderr=subprocess.DEVNULL,
                                 env={}, timeout=30, close_fds=True)
            if job.returncode or out.tell() > MAX:
                return
            out.seek(0)
            self.wfile.write(out.read())


if os.path.exists(SOCKET):
    os.unlink(SOCKET)
with socketserver.UnixStreamServer(SOCKET, Handler) as server:
    os.chmod(SOCKET, 0o666)
    server.serve_forever()
