"""Validated wire contract for shared operational state."""

from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field


MutationType = Literal[
    "bootstrap",
    "workspace.replace",
    "fleet.replace",
    "drawings.replace",
    "aircraft.replace",
    "missions.replace",
    "commands.replace",
    "trails.replace",
    "runtime.replace",
    "simulation.replace",
    "configuration.replace",
]


class OperationalMutation(BaseModel):
    workspace_id: str = Field(
        default="default",
        min_length=1,
        max_length=128,
        pattern=r"^[A-Za-z0-9_.-]+$",
    )
    command_id: UUID
    client_id: str = Field(
        min_length=1,
        max_length=128,
        pattern=r"^[A-Za-z0-9_.-]+$",
    )
    expected_revision: int = Field(ge=0)
    type: MutationType
    payload: dict[str, Any]
