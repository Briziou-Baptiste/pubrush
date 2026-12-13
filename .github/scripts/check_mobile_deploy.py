#!/usr/bin/env python3
"""Determine whether the CI run should publish an Expo/EAS Preview mobile update.

Rules:
- Never publish on pull_request or on any ref other than refs/heads/main.
- On workflow_dispatch on refs/heads/main, publish only when MANUAL_PUBLISH == "true".
- On push to refs/heads/main, if PAUSE_AUTO_EAS_PREVIEW is truthy ("true", "1", "yes", "on"),
  suspend automatic EAS Preview publication cleanly without affecting CI validation jobs.
- Otherwise on push to refs/heads/main, publish only when the git diff between BEFORE_SHA
  and AFTER_SHA includes at least one mobile runtime/config/dependency/asset file.
- Pure documentation, backend, web, Kubernetes, CI workflow, or mobile-only test/lint
  changes must not trigger automatic EAS Preview publication.
"""

from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path, PurePosixPath
import subprocess
import sys
from typing import Iterable, List, Optional


ZERO_SHA = "0" * 40
EXCLUDED_MOBILE_EXACT_PATHS = frozenset({
    "mobile/eslint.config.js",
    "mobile/.gitignore",
})
EXCLUDED_MOBILE_TOP_DIRS = frozenset({
    "tests",
    ".vscode",
})


@dataclass(frozen=True)
class DeliveryDecision:
    should_deploy_mobile: bool
    decision: str
    matched_paths: tuple[str, ...] = ()


def normalize_repo_path(path: str) -> str:
    cleaned = path.strip().replace("\\", "/")
    while cleaned.startswith("./"):
        cleaned = cleaned[2:]
    if not cleaned:
        return ""
    return PurePosixPath(cleaned).as_posix()


def is_mobile_runtime_path(path: str) -> bool:
    normalized = normalize_repo_path(path)
    if not normalized:
        return False
    parts = PurePosixPath(normalized).parts
    if len(parts) < 2 or parts[0] != "mobile":
        return False
    if normalized in EXCLUDED_MOBILE_EXACT_PATHS:
        return False
    if parts[1] in EXCLUDED_MOBILE_TOP_DIRS:
        return False
    if normalized.lower().endswith(".md"):
        return False
    return True


def filter_mobile_runtime_paths(paths: Iterable[str]) -> List[str]:
    matched = [
        normalize_repo_path(path)
        for path in paths
        if is_mobile_runtime_path(path)
    ]
    return sorted(set(matched))


def _git_commit_exists(repo_dir: Path, sha: str) -> bool:
    proc = subprocess.run(
        ["git", "-C", str(repo_dir), "cat-file", "-e", f"{sha}^{{commit}}"],
        capture_output=True,
        text=True,
        check=False,
    )
    return proc.returncode == 0


def _git_changed_files(repo_dir: Path, before_sha: str, after_sha: str) -> List[str]:
    proc = subprocess.run(
        [
            "git",
            "-C",
            str(repo_dir),
            "diff",
            "--name-only",
            "-z",
            "--no-renames",
            before_sha,
            after_sha,
        ],
        capture_output=True,
        check=True,
    )
    raw_entries = proc.stdout.decode("utf-8", errors="surrogateescape").split("\0")
    return [entry for entry in raw_entries if entry]


TRUTHY_FLAGS = frozenset({"1", "true", "yes", "on"})


def _is_truthy(value: str) -> bool:
    return value.strip().lower() in TRUTHY_FLAGS


def evaluate_delivery(
    *,
    event_name: str,
    ref: str,
    before_sha: str = "",
    after_sha: str = "",
    manual_publish: str = "",
    pause_auto_eas_preview: str = "",
    repo_dir: Optional[Path] = None,
) -> DeliveryDecision:
    event = event_name.strip()
    target_ref = ref.strip()

    if event == "workflow_dispatch":
        if target_ref != "refs/heads/main":
            return DeliveryDecision(False, "ref_not_main")
        if manual_publish.strip().lower() == "true":
            return DeliveryDecision(True, "manual_dispatch_main")
        return DeliveryDecision(False, "manual_dispatch_not_requested")

    if event != "push":
        return DeliveryDecision(False, f"event_not_eligible:{event or 'unknown'}")

    if target_ref != "refs/heads/main":
        return DeliveryDecision(False, "ref_not_main")

    if _is_truthy(pause_auto_eas_preview):
        return DeliveryDecision(False, "auto_eas_preview_paused")

    before = before_sha.strip()
    after = after_sha.strip()
    if not before or before == ZERO_SHA or not after:
        return DeliveryDecision(False, "missing_or_zero_before_sha")

    if before == after:
        return DeliveryDecision(False, "identical_before_and_after_sha")

    root = repo_dir or Path.cwd()
    if not _git_commit_exists(root, before) or not _git_commit_exists(root, after):
        return DeliveryDecision(False, "unresolvable_commit_range")

    changed_files = _git_changed_files(root, before, after)
    matched = filter_mobile_runtime_paths(changed_files)
    if matched:
        return DeliveryDecision(True, "mobile_runtime_changes_detected", tuple(matched))
    return DeliveryDecision(False, "no_mobile_runtime_changes")


def write_github_outputs(decision: DeliveryDecision, output_path: Optional[str]) -> None:
    lines = [
        f"should_deploy_mobile={'true' if decision.should_deploy_mobile else 'false'}",
        f"decision={decision.decision}",
    ]
    if output_path:
        with open(output_path, "a", encoding="utf-8") as handle:
            for line in lines:
                handle.write(f"{line}\n")


def main() -> int:
    result = evaluate_delivery(
        event_name=os.environ.get("EVENT_NAME", ""),
        ref=os.environ.get("REF", ""),
        before_sha=os.environ.get("BEFORE_SHA", ""),
        after_sha=os.environ.get("AFTER_SHA", ""),
        manual_publish=os.environ.get("MANUAL_PUBLISH", ""),
        pause_auto_eas_preview=os.environ.get("PAUSE_AUTO_EAS_PREVIEW", ""),
        repo_dir=Path.cwd(),
    )
    write_github_outputs(result, os.environ.get("GITHUB_OUTPUT"))
    print(
        f"should_deploy_mobile={'true' if result.should_deploy_mobile else 'false'} "
        f"decision={result.decision}"
    )
    if result.matched_paths:
        print("matched_mobile_paths:")
        for item in result.matched_paths:
            print(f"  - {item}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
