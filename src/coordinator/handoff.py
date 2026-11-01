"""The bus's port stays open across a planned restart: `web restart` holds the listening socket the stopping server gives it
until the starting server takes it, so a connection made meanwhile waits in the kernel's queue and the new server answers it.
Nothing is served in between: only the server holding the bus lock ever accepts, so the bus keeps its one writer.

Each side keeps its own reference until the other says it has the socket. macOS's collector of descriptors in flight over
Unix sockets flushes a socket whose only reference sits in a message nobody has received yet (a connection the holder has
not accepted): the listener keeps its port and shows LISTEN, but its receive side is shut (rcvbuf 0), so the kernel resets
every connection to it, for good. A giver that exited right after sending left exactly that (FAILURES.md, 2026-11-01), so the
giver waits for the holder's `kept`, and the holder for the taker's `took`."""
import socket
import threading
from contextlib import contextmanager
from pathlib import Path

# How long either side waits on the holder before going on without it.
WAIT = 5


def where() -> Path:
    """The holder's Unix socket, beside the bus it serves; read at call time so a test's bus moves it too."""
    from coordinator import bus
    return bus.DIR / "handoff.sock"


@contextmanager
def hold(path: Path | None = None):
    """For the life of the block, keep the listening socket a stopping server gives, for the next server to take."""
    path = path or where()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.unlink(missing_ok=True)
    listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    listener.bind(str(path))
    path.chmod(0o600)
    listener.listen()
    kept: list[socket.socket] = []
    thread = threading.Thread(target=_serve, args=(listener, kept), daemon=True)
    thread.start()
    try:
        yield
    finally:
        listener.close()
        path.unlink(missing_ok=True)
        thread.join(WAIT)
        for sock in kept:
            sock.close()


def _serve(listener: socket.socket, kept: list) -> None:
    while True:
        try:
            conn, _ = listener.accept()
        except OSError:
            return
        with conn:
            try:
                conn.settimeout(WAIT)
                message, fds, _, _ = socket.recv_fds(conn, 64, 1)
                if message == b"give" and fds:
                    kept[:] = [socket.socket(fileno=fds[0])]
                    conn.sendall(b"kept")
                elif message == b"take" and kept:
                    socket.send_fds(conn, [b"ok"], [kept[0].fileno()])
                    # Ours is closed only once the taker has its own, so the socket is never only in flight.
                    if conn.recv(4) == b"took":
                        kept.pop().close()
                else:
                    conn.sendall(b"none")
            except OSError:
                continue


def _connect(path: Path) -> socket.socket | None:
    conn = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    conn.settimeout(WAIT)
    try:
        conn.connect(str(path))
    except OSError:
        conn.close()
        return None
    return conn


def give(sock: socket.socket, path: Path | None = None) -> bool:
    """Hand a listening socket to a restart holding the port, returning once the holder has it, so the caller may exit;
    False when no restart holds the port (a plain stop) or it never said it kept the socket, and the port then closes."""
    conn = _connect(path or where())
    if conn is None:
        return False
    with conn:
        try:
            socket.send_fds(conn, [b"give"], [sock.fileno()])
            return conn.recv(4) == b"kept"
        except OSError:
            return False


def flushed(sock: socket.socket) -> bool:
    """A listener the kernel shut for reading: it holds its port but resets every connection, so it can never serve."""
    return sock.getsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF) == 0


def take(port: int, path: Path | None = None) -> socket.socket | None:
    """The listening socket a restart held for this port, still listening with its queued connections; None to bind afresh."""
    if not port:
        return None
    conn = _connect(path or where())
    if conn is None:
        return None
    with conn:
        try:
            conn.sendall(b"take")
            _, fds, _, _ = socket.recv_fds(conn, 64, 1)
        except OSError:
            return None
        if fds:
            try:
                conn.sendall(b"took")
                # The holder hangs up once its copy is closed, so a port freed below is free for a fresh bind at once.
                conn.recv(1)
            except OSError:
                pass
    if not fds:
        return None
    sock = socket.socket(fileno=fds[0])
    if sock.getsockname()[1] != port:
        sock.close()
        return None
    if flushed(sock):
        # Closed, it frees the port for a fresh bind; the connections queued on it were reset already.
        print(f"bus=handoff-flushed port={port} the held listener was shut by the kernel; binding the port afresh", flush=True)
        sock.close()
        return None
    return sock
