"""What every wired Session is told it can use: Agent Types, Message Types, the Sessions on the bus, and the repos."""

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
                       sessions=[f"{s.key} in {s.repo or 'no repo'}: {s.id}" for s in sorted(self.bus.sessions(), key=lambda s: s.key) if s.is_live],
                       repos=self.repo_list())

    def repo_list(self) -> list[str]:
        return self.repos.list(self.config.current().development_path)
