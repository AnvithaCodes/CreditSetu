"""Retain the historical schema for Platform-only recovery codes."""
from sqlalchemy import ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from .core import Base


class RecoveryCode(Base):
    __tablename__ = "platform_recovery_codes"
    digest: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("platform_users.id"), index=True)
    expires: Mapped[int]
    used: Mapped[bool] = mapped_column(default=False)

