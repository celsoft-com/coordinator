"""The system's services, each with one responsibility, wired together: settings, the catalog, the launcher, messaging,
Wake-Ups, and tracking Herdr."""

from pathlib import Path

from coordinator import agent_types
from coordinator.bus import Bus
from coordinator.herdr import Herdr
from coordinator.repos import Repos
from coordinator.system.catalog import Catalogs
from coordinator.system.config import Config
from coordinator.system.errors import Refused
from coordinator.system.launcher import Launcher
from coordinator.system.messaging import Messaging
from coordinator.system.tracker import Tracker
from coordinator.system.waker import Waker

__all__ = ["Refused", "System"]


class System:
    def __init__(self, bus: Bus, state: Path, bus_url: str, herdr: Herdr | None = None, types_folder: Path | None = None,
                 workspace: str | None = None, launches: bool = True):
        self.bus = bus
        self.herdr = herdr or Herdr()
        self.types = agent_types.load(types_folder) if types_folder else agent_types.load()
        self.config = Config(bus)
        self.catalogs = Catalogs(bus, self.types, Repos(), self.config)
        self.launcher = Launcher(bus, self.herdr, self.config, self.catalogs, self.types, state, bus_url, workspace, launches)
        self.waker = Waker(bus, self.herdr, self.config)
        self.messaging = Messaging(bus, self.launcher, self.catalogs, self.waker)
        self.tracker = Tracker(bus, self.herdr)
