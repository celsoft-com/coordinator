"""What every wired Session is told it can use: Agent Types, Message Types, the Sessions on the bus, and the repos."""

import hashlib
import json

from coordinator import messages
from coordinator.agent_types import AgentType
from coordinator.bus import Bus
from coordinator.messages import Catalog
from coordinator.repos import Repos
from coordinator.system.config import Config


class Catalogs:
    def __init__(self, bus: Bus, types: dict[str, AgentType], repos: Repos, config: Config):
        self.bus, self.types, self.repos, self.config = bus, types, repos, config

    def current(self) -> Catalog:
        return Catalog(agents=[t.catalog() for t in self.types.values()],
                       sessions=sorted(s.address for s in self.bus.sessions() if s.is_live and s.address),
                       repos=self.repo_list())

    def fingerprint(self) -> str:
        """What a change to the catalog's tools means: every Agent Type as defined, and every Message Type with its schema."""
        tools = {"agents": [t.model_dump(mode="json") for t in self.types.values()], "messages": [t.catalog() for t in messages.TYPES.values()]}
        return hashlib.sha256(json.dumps(tools, sort_keys=True).encode()).hexdigest()

    def check(self) -> bool:
        """Note a changed catalog, as after a restart that brought new or changed Message or Agent Types."""
        return self.bus.fingerprint_catalog(self.fingerprint())

    def repo_list(self) -> list[str]:
        return self.repos.list(self.config.current().development_path)
