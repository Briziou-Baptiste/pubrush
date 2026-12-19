import logging
import re
from typing import Any, List, Tuple


class SensitiveDataFilter(logging.Filter):
    """Filtre de logging pour assainir et masquer les jetons, codes et secrets."""

    PATTERNS: List[Tuple[re.Pattern, str]] = [
        # Authorization: Bearer <secret> or Bearer <secret>
        (
            re.compile(
                r"((?i:authorization\s*:\s*)?bearer\s+)(?:\"[^\"]*\"|'[^']*'|[^\s\"',]+)",
                re.IGNORECASE,
            ),
            r"\1[REDACTED]",
        ),
        # access_token=<secret>
        (
            re.compile(
                r"(\baccess_token=)(?:\"[^\"]*\"|'[^']*'|[^&\s\"',]+)",
                re.IGNORECASE,
            ),
            r"\1[REDACTED]",
        ),
        # token=<secret> (also handles URL-encoded token%3D<secret>)
        (
            re.compile(
                r"(\b(?:token|ticket)(?:=|%3D))(?:\"[^\"]*\"|'[^']*'|[^&\s\"',\]]+)",
                re.IGNORECASE,
            ),
            r"\1[REDACTED]",
        ),
        # code=<secret>
        (
            re.compile(
                r"(\bcode=)(?:\"[^\"]*\"|'[^']*'|[^&\s\"',]+)",
                re.IGNORECASE,
            ),
            r"\1[REDACTED]",
        ),
        (re.compile(r"(/(?:barathons/by-code|join)/)[A-Za-z0-9_-]+", re.IGNORECASE), r"\1[REDACTED]"),
        (re.compile(r"(\bX-Admission-Key\s*:\s*)[A-Za-z0-9_-]+", re.IGNORECASE), r"\1[REDACTED]"),
        (re.compile(r"(\b__Host-pubrush_session=)[A-Za-z0-9_-]+", re.IGNORECASE), r"\1[REDACTED]"),
        (re.compile(r"(\bX-CSRF-Token\s*:\s*)[a-f0-9]+", re.IGNORECASE), r"\1[REDACTED]"),
        (re.compile(r"(\bpubrush\.v1,\s*ticket\.)[A-Za-z0-9_-]+"), r"\1[REDACTED]"),
        (re.compile(r"(\bticket\.)[A-Za-z0-9_-]{43}\b"), r"\1[REDACTED]"),
        # JSON fields: "code": "...", "token": "...", "upload_token": "...", "access_token": "..."
        (
            re.compile(
                r'("(?:code|join_code|ticket|upload_token|token|access_token|csrf_token)"\s*:\s*)"[^"]+"',
                re.IGNORECASE,
            ),
            r'\1"[REDACTED]"',
        ),
        # Geographic coordinates in query strings (e.g. lat=48.8566&lon=2.3522)
        (
            re.compile(
                r"(\b(?:lat|lon|lng|latitude|longitude)(?:=|%3D))-?\d+(?:\.\d+)?",
                re.IGNORECASE,
            ),
            r"\1[REDACTED]",
        ),
        # Geographic coordinates in JSON logs
        (
            re.compile(
                r'("(?:lat|lon|lng|latitude|longitude)"\s*:\s*)-?\d+(?:\.\d+)?',
                re.IGNORECASE,
            ),
            r"\1\"[REDACTED]\"",
        ),
    ]

    @classmethod
    def redact(cls, text: str) -> str:
        """Remplace les secrets connus par [REDACTED]."""
        if not isinstance(text, str):
            return text
        result = text
        for pattern, replacement in cls.PATTERNS:
            result = pattern.sub(replacement, result)
        return result

    def _redact_value(self, val: Any) -> Any:
        if isinstance(val, str):
            return self.redact(val)
        if isinstance(val, tuple):
            return tuple(self._redact_value(x) for x in val)
        if isinstance(val, list):
            return [self._redact_value(x) for x in val]
        if isinstance(val, dict):
            return {k: self._redact_value(v) for k, v in val.items()}
        return val

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.msg, str):
            if record.args:
                # Preserve uvicorn.access 5-tuple args required by uvicorn.logging.AccessFormatter
                if (
                    record.name == "uvicorn.access"
                    and isinstance(record.args, tuple)
                    and len(record.args) == 5
                ):
                    record.msg = self.redact(record.msg)
                    record.args = self._redact_value(record.args)
                else:
                    try:
                        formatted = record.msg % record.args
                        record.msg = self.redact(formatted)
                        record.args = ()
                    except Exception:
                        record.msg = self.redact(record.msg)
                        record.args = self._redact_value(record.args)
            else:
                record.msg = self.redact(record.msg)
        if getattr(record, "exc_text", None) and isinstance(record.exc_text, str):
            record.exc_text = self.redact(record.exc_text)
        return True


def setup_logging_filters() -> None:
    """Configure SensitiveDataFilter sur le root logger et les loggers uvicorn."""
    filt = SensitiveDataFilter()
    target_loggers = [
        logging.getLogger(),
        logging.getLogger("uvicorn"),
        logging.getLogger("uvicorn.access"),
        logging.getLogger("uvicorn.error"),
    ]
    for target in target_loggers:
        if not any(isinstance(f, SensitiveDataFilter) for f in target.filters):
            target.addFilter(filt)
        for handler in target.handlers:
            if not any(isinstance(f, SensitiveDataFilter) for f in handler.filters):
                handler.addFilter(filt)
