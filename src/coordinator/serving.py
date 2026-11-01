"""What the bus server and the Web Page's server share: a client that hangs up before its reply is one quiet line, never a traceback."""
from http.server import BaseHTTPRequestHandler

from coordinator.watch import fmt


class Handler(BaseHTTPRequestHandler):
    """A request handler whose client going away mid-request (a Watcher stopped, a phone that lost signal) prints one line
    naming the request and its caller; any other error still reaches socketserver's handle_error and shows its traceback."""

    sys_version = ""
    # Which server this is, in the gone line.
    kind = "http"

    def log_message(self, *args) -> None:
        pass

    def handle(self) -> None:
        self.doing = None
        try:
            super().handle()
        except ConnectionError as e:
            print(fmt(**{self.kind: "client-gone", "doing": self.doing or self.request_line(), "caller": self.who(),
                         "error": type(e).__name__}), flush=True)

    def who(self) -> str:
        # The line must print whatever state the request was cut off in, its headers not yet read included.
        try:
            return self.caller()
        except Exception:
            return "unknown"

    def request_line(self) -> str:
        command, path = getattr(self, "command", None), getattr(self, "path", None)
        return f"{command} {path}" if command else "before its request line"

    def caller(self) -> str:
        """Who sent the request, as best this server knows it."""
        return self.client_address[0]
