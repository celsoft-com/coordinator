"""The bus's port stays open across a planned restart: `web restart` holds the listening socket the stopping server gives it
until the starting server takes it, so a connection made meanwhile waits in the kernel's queue and the new server answers it.
Nothing is served in between: only the server holding the bus lock ever accepts, so the bus keeps its one writer."""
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
                elif message == b"take" and kept:
                    socket.send_fds(conn, [b"ok"], [kept[0].fileno()])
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
    """Hand a listening socket to a restart holding the port; False when none is (a plain stop), and the port then closes."""
    conn = _connect(path or where())
    if conn is None:
        return False
    with conn:
        try:
            socket.send_fds(conn, [b"give"], [sock.fileno()])
            return True
        except OSError:
            return False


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
    if not fds:
        return None
    sock = socket.socket(fileno=fds[0])
    if sock.getsockname()[1] != port:
        sock.close()
        return None
    return sock
