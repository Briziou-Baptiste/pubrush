import os
import time
from collections import OrderedDict, deque
from typing import Optional
from fastapi import HTTPException, Request, status


class InMemoryRateLimiter:
    """
    Sliding window in-memory rate limiter.
    Limits each client IP to `requests_limit` requests within `window_seconds`.
    Automatically handles X-Forwarded-For headers when behind reverse proxies / K8s ingress.
    """

    def __init__(self, requests_limit: int, window_seconds: int, max_identifiers: Optional[int] = None):
        self.requests_limit = requests_limit
        self.window_seconds = window_seconds
        self.max_identifiers = max_identifiers
        self.requests: OrderedDict[str, deque[float]] = OrderedDict()

    def _get_client_identifier(self, request: Request) -> str:
        client_host = request.client.host if request.client else "127.0.0.1"

        # Only trust X-Forwarded-For if client_host is loopback, internal test client, or explicitly configured trusted proxy
        trusted_proxies_env = os.getenv("TRUSTED_PROXIES", "")
        trusted_proxies = {p.strip() for p in trusted_proxies_env.split(",") if p.strip()}
        is_trusted = client_host in ("127.0.0.1", "::1", "testclient") or client_host in trusted_proxies

        if is_trusted:
            forwarded = request.headers.get("X-Forwarded-For")
            if forwarded:
                return forwarded.split(",")[0].strip()

        return client_host

    async def __call__(self, request: Request):
        self.check_key(self._get_client_identifier(request))

    def check_key(self, identifier: str) -> None:
        if os.getenv("TESTING", "").lower() == "true":
            return

        now = time.monotonic()
        cutoff = now - self.window_seconds
        # The map is ordered by the last accepted request. Evict expired keys from the head.
        while self.requests and next(iter(self.requests.values()))[-1] <= cutoff:
            self.requests.popitem(last=False)

        history = self.requests.get(identifier)
        if history is None:
            if self.max_identifiers is not None and len(self.requests) >= self.max_identifiers:
                self._reject(self.window_seconds)
            history = self.requests[identifier] = deque()

        while history and history[0] <= cutoff:
            history.popleft()
        if len(history) >= self.requests_limit:
            self._reject(int(history[0] + self.window_seconds - now) + 1)

        history.append(now)
        self.requests.move_to_end(identifier)

    @staticmethod
    def _reject(retry_after: int) -> None:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Trop de requêtes. Veuillez patienter avant de réessayer.",
            headers={"Retry-After": str(retry_after), "Cache-Control": "no-store"},
        )
