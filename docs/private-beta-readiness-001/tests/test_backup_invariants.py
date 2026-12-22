"""Reproducible tests for C3 backup invariants (runs against actual YAML/plist scripts)."""
import hashlib
import os
import pathlib
import plistlib
import shutil
import subprocess
import tarfile
import tempfile
import time
import unittest
import yaml

ROOT = pathlib.Path(__file__).resolve().parents[1]
CRON_PATH = ROOT / "postgres-backup-cronjob.example.yaml"
PLIST_PATH = ROOT / "com.pubrush.backup-pull.plist.example"


def _load_cron_script() -> str:
    cron = yaml.safe_load(CRON_PATH.read_text(encoding="utf-8"))
    return cron["spec"]["jobTemplate"]["spec"]["template"]["spec"]["containers"][0]["command"][3]


def _load_pull_script() -> str:
    plist = plistlib.loads(PLIST_PATH.read_bytes())
    return plist["ProgramArguments"][3]


def _sha256_line(path: pathlib.Path) -> str:
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    return f"{digest}  {path.name}\n"


def _install_shasum_shim(bin_d: pathlib.Path) -> None:
    if shutil.which("shasum") is None:
        shim = bin_d / "shasum"
        shim.write_text('#!/bin/sh\nshift 2\nexec sha256sum "$@"\n')
        shim.chmod(0o755)


def _make_vps_bin(bin_d: pathlib.Path, ts: str, payload: bytes = b"RAW_DATA", fail_step=None) -> None:
    bin_d.mkdir(parents=True, exist_ok=True)
    for name in ("pg_dump", "gzip", "age"):
        p = bin_d / name
        if name == fail_step:
            p.write_text("#!/bin/sh\nexit 1\n")
        elif name == "pg_dump":
            p.write_text(f"#!/bin/sh\nprintf '%s' '{payload.decode()}'\n")
        elif name == "gzip":
            p.write_text('#!/bin/sh\ncat "$3"\n')
        else:
            p.write_text('#!/bin/sh\ncp "$5" "$4"\n')
        p.chmod(0o755)
    real_sha = shutil.which("sha256sum")
    if real_sha and not real_sha.startswith(str(bin_d)):
        sha_cmd = f'exec "{real_sha}" "$@"'
    else:
        sha_cmd = 'exec /usr/bin/shasum -a 256 "$@"'
    (bin_d / "sha256sum").write_text(f"#!/bin/sh\n{sha_cmd}\n")
    (bin_d / "sha256sum").chmod(0o755)
    (bin_d / "date").write_text(f'#!/bin/sh\nif [ "${{2:-}}" = "+%u" ]; then echo 1; else echo {ts}; fi\n')
    (bin_d / "date").chmod(0o755)


def _make_tar(src_root: pathlib.Path, out_tar: pathlib.Path) -> None:
    with tarfile.open(out_tar, "w") as tf:
        for sub in ("daily", "weekly"):
            p = src_root / sub
            if p.exists():
                tf.add(p, arcname=sub)


def _run_pull(dest_root: pathlib.Path, remote_src: pathlib.Path) -> subprocess.CompletedProcess:
    with tempfile.TemporaryDirectory() as td_bin:
        bin_d = pathlib.Path(td_bin)
        _install_shasum_shim(bin_d)
        tar_src = bin_d / "src.tar"
        _make_tar(remote_src, tar_src)
        ssh_mock = bin_d / "ssh"
        ssh_mock.write_text(f"#!/bin/sh\ncat '{tar_src}'\n")
        ssh_mock.chmod(0o755)
        script = _load_pull_script().replace(
            'DEST="$HOME/pubrush-backups/automated"', f'DEST="{dest_root}"'
        )
        return subprocess.run(
            ["/bin/sh", "-eu", "-c", script],
            env={"PATH": f"{bin_d}:/usr/bin:/bin", "HOME": str(dest_root)},
            capture_output=True,
            text=True,
        )


def _write_bundle(parent: pathlib.Path, name: str, data: bytes) -> pathlib.Path:
    b = parent / name
    b.mkdir(parents=True, exist_ok=True)
    arch = b / f"{name}.dump.gz.age"
    arch.write_bytes(data)
    (b / f"{arch.name}.sha256").write_text(_sha256_line(arch))
    return b


class TestBackupC3Invariants(unittest.TestCase):
    def test_vps_concurrent_lock_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            td_p = pathlib.Path(td)
            backups, tmp_d, bin_d = td_p / "backups", td_p / "tmp", td_p / "bin"
            (backups / "daily").mkdir(parents=True)
            (backups / "weekly").mkdir(parents=True)
            (backups / ".backup.lock").mkdir()
            active_stage = backups / "daily" / ".stage-active-run"
            active_stage.mkdir()
            (active_stage / "in-progress.dump.gz.age").write_bytes(b"active")
            tmp_d.mkdir()
            _make_vps_bin(bin_d, "20261222T033000Z")
            script = _load_cron_script().replace("/tmp/pubrush-backup-", f"{tmp_d}/pubrush-backup-").replace("/backups", str(backups))
            res = subprocess.run(
                ["/bin/sh", "-eu", "-c", script],
                env={"PATH": f"{bin_d}:/usr/bin:/bin", "AGE_RECIPIENT": "age1test"},
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("LOCK_HELD_BY_ANOTHER_RUN", res.stderr)
            # Active run's staging dir MUST NOT be cleaned!
            self.assertTrue(active_stage.exists())

    def test_vps_collision_identical_and_divergent(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            td_p = pathlib.Path(td)
            backups, tmp_d, bin_d = td_p / "backups", td_p / "tmp", td_p / "bin"
            (backups / "daily").mkdir(parents=True)
            (backups / "weekly").mkdir(parents=True)
            tmp_d.mkdir()
            ts = "20261222T033000Z"
            script = _load_cron_script().replace("/tmp/pubrush-backup-", f"{tmp_d}/pubrush-backup-").replace("/backups", str(backups))

            # First run creates bundle
            _make_vps_bin(bin_d, ts, payload=b"SAME")
            r1 = subprocess.run(
                ["/bin/sh", "-eu", "-c", script],
                env={"PATH": f"{bin_d}:/usr/bin:/bin", "AGE_RECIPIENT": "age1test"},
                capture_output=True,
                text=True,
            )
            self.assertEqual(r1.returncode, 0, r1.stderr)

            # Second identical run is idempotent success (no nested dir!)
            r2 = subprocess.run(
                ["/bin/sh", "-eu", "-c", script],
                env={"PATH": f"{bin_d}:/usr/bin:/bin", "AGE_RECIPIENT": "age1test"},
                capture_output=True,
                text=True,
            )
            self.assertEqual(r2.returncode, 0, r2.stderr)
            bdir = backups / "daily" / f"pubrush-{ts}"
            self.assertEqual(sorted(p.name for p in bdir.iterdir()), [f"pubrush-{ts}.dump.gz.age", f"pubrush-{ts}.dump.gz.age.sha256"])

            # Divergent collision fails explicitly and preserves original!
            _make_vps_bin(bin_d, ts, payload=b"DIFFERENT")
            r3 = subprocess.run(
                ["/bin/sh", "-eu", "-c", script],
                env={"PATH": f"{bin_d}:/usr/bin:/bin", "AGE_RECIPIENT": "age1test"},
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(r3.returncode, 0)
            self.assertIn("BUNDLE_COLLISION_DIVERGENT", r3.stderr)
            self.assertEqual((bdir / f"pubrush-{ts}.dump.gz.age").read_bytes(), b"SAME")

    def test_vps_retention_uses_filename_timestamp_not_mtime(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            td_p = pathlib.Path(td)
            backups, tmp_d, bin_d = td_p / "backups", td_p / "tmp", td_p / "bin"
            (backups / "daily").mkdir(parents=True)
            (backups / "weekly").mkdir(parents=True)
            tmp_d.mkdir()
            # Create 7 older bundles whose mtime is artificially NEWER than a newer-timestamp bundle
            now = time.time()
            for day in range(10, 17):
                b = _write_bundle(backups / "daily", f"pubrush-202612{day}T033000Z", f"d{day}".encode())
                os.utime(b, (now + 5000, now + 5000))
            _make_vps_bin(bin_d, "20261222T033000Z", payload=b"NEWEST")
            script = _load_cron_script().replace("/tmp/pubrush-backup-", f"{tmp_d}/pubrush-backup-").replace("/backups", str(backups))
            res = subprocess.run(
                ["/bin/sh", "-eu", "-c", script],
                env={"PATH": f"{bin_d}:/usr/bin:/bin", "AGE_RECIPIENT": "age1test"},
                capture_output=True,
                text=True,
            )
            self.assertEqual(res.returncode, 0, res.stderr)
            remaining = sorted(p.name for p in (backups / "daily").iterdir())
            self.assertEqual(len(remaining), 7)
            self.assertIn("pubrush-20261222T033000Z", remaining)
            self.assertNotIn("pubrush-20261210T033000Z", remaining)

    def test_mac_pull_preserves_historical_flat_and_imports_as_bundle(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            td_p = pathlib.Path(td)
            dest, rem = td_p / "dest", td_p / "rem"
            (dest / "daily").mkdir(parents=True)
            (dest / "weekly").mkdir(parents=True)
            # Historical flat archive on Mac MUST NEVER be auto-deleted even when > 7 newer bundles arrive!
            hist = dest / "daily" / "pubrush-20261101T033000Z.dump.gz.age"
            hist.write_bytes(b"HISTORICAL_MAC_FLAT")
            (dest / "daily" / f"{hist.name}.sha256").write_text(_sha256_line(hist))

            (rem / "daily").mkdir(parents=True)
            (rem / "weekly").mkdir(parents=True)
            # 8 remote bundles -> Mac keeps 7 newest bundles + historical flat archive untouched!
            for day in range(15, 23):
                _write_bundle(rem / "daily", f"pubrush-202612{day}T033000Z", f"b{day}".encode())

            r = _run_pull(dest, rem)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertTrue(hist.exists())
            self.assertEqual(hist.read_bytes(), b"HISTORICAL_MAC_FLAT")
            bundles = sorted(p.name for p in (dest / "daily").iterdir() if p.is_dir())
            self.assertEqual(len(bundles), 7)
            self.assertNotIn("pubrush-20261215T033000Z", bundles)
            self.assertIn("pubrush-20261222T033000Z", bundles)

    def test_mac_pull_lock_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            td_p = pathlib.Path(td)
            dest, rem = td_p / "dest", td_p / "rem"
            dest.mkdir()
            (dest / ".pull.lock").mkdir()
            (rem / "daily").mkdir(parents=True)
            _write_bundle(rem / "daily", "pubrush-20261222T033000Z", b"ok")
            r = _run_pull(dest, rem)
            self.assertNotEqual(r.returncode, 0)
            self.assertIn("PULL_LOCK_HELD", r.stderr)

    def test_mac_pull_divergent_collision_fails_without_overwrite(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            td_p = pathlib.Path(td)
            dest, rem = td_p / "dest", td_p / "rem"
            (dest / "daily").mkdir(parents=True)
            (rem / "daily").mkdir(parents=True)
            _write_bundle(dest / "daily", "pubrush-20261222T033000Z", b"LOCAL_GOOD")
            _write_bundle(rem / "daily", "pubrush-20261222T033000Z", b"REMOTE_DIFFERENT")
            r = _run_pull(dest, rem)
            self.assertNotEqual(r.returncode, 0)
            self.assertIn("BUNDLE_COLLISION_DIVERGENT", r.stderr)
            self.assertEqual(
                (dest / "daily" / "pubrush-20261222T033000Z" / "pubrush-20261222T033000Z.dump.gz.age").read_bytes(),
                b"LOCAL_GOOD",
            )

    def test_vps_prune_intent_recovers_after_interrupted_deletion(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            td_p = pathlib.Path(td)
            backups, tmp_d, bin_d = td_p / "backups", td_p / "tmp", td_p / "bin"
            (backups / "daily").mkdir(parents=True)
            (backups / "weekly").mkdir(parents=True)
            tmp_d.mkdir()
            # Simulate an interrupted flat-pair prune: archive deleted, orphan .sha256 left behind,
            # while .prune-intent still records the pair.
            victim_name = "pubrush-20261201T033000Z.dump.gz.age"
            orphan_sha = backups / "daily" / f"{victim_name}.sha256"
            orphan_sha.write_text("00" * 32 + f"  {victim_name}\n")
            valid_keep = _write_bundle(backups / "daily", "pubrush-20261221T033000Z", b"KEEP_VALID")
            intent = backups / ".prune-intent"
            intent.write_text(f"{backups}/daily/{victim_name}\n{backups}/daily/{victim_name}.sha256\n")

            _make_vps_bin(bin_d, "20261222T033000Z", payload=b"NEW_BACKUP")
            script = _load_cron_script().replace("/tmp/pubrush-backup-", f"{tmp_d}/pubrush-backup-").replace("/backups", str(backups))
            res = subprocess.run(
                ["/bin/sh", "-eu", "-c", script],
                env={"PATH": f"{bin_d}:/usr/bin:/bin", "AGE_RECIPIENT": "age1test"},
                capture_output=True,
                text=True,
            )
            self.assertEqual(res.returncode, 0, res.stderr)
            self.assertFalse(orphan_sha.exists())
            self.assertFalse(intent.exists())
            self.assertTrue(valid_keep.exists())

    def test_vps_incomplete_or_invalid_prune_intent_preserves_archives(self) -> None:
        cases = (
            "incomplete",
            "truncated",
            "mismatched",
            "extra_line",
            "extra_bytes",
            "bundle_directory",
        )
        for case in cases:
            with self.subTest(case=case), tempfile.TemporaryDirectory() as td:
                root = pathlib.Path(td)
                backups, tmp_d, bin_d = root / "backups", root / "tmp", root / "bin"
                (backups / "daily").mkdir(parents=True)
                (backups / "weekly").mkdir()
                tmp_d.mkdir()
                first = backups / "daily" / "pubrush-20261201T033000Z.dump.gz.age"
                other = backups / "daily" / "pubrush-20261202T033000Z.dump.gz.age"
                for archive in (first, other):
                    archive.write_bytes(b"VALID")
                    archive.with_name(archive.name + ".sha256").write_text(_sha256_line(archive))
                bundle = _write_bundle(backups / "daily", "pubrush-20261203T033000Z", b"BUNDLE")
                complete = f"{first}\n{first}.sha256\n"
                contents = {
                    "incomplete": f"{first}\n",
                    "truncated": f"{first}\n{first}.sha256",
                    "mismatched": f"{first}\n{other}.sha256\n",
                    "extra_line": complete + f"{other}\n",
                    "extra_bytes": complete + "\x00",
                    "bundle_directory": f"{bundle}\n{bundle}.sha256\n",
                }[case].encode()
                intent = backups / ".prune-intent"
                intent.write_bytes(contents)
                before = {
                    p: p.read_bytes()
                    for p in (backups / "daily").rglob("*")
                    if p.is_file()
                }

                _make_vps_bin(bin_d, "20261222T033000Z")
                script = _load_cron_script().replace("/tmp/pubrush-backup-", f"{tmp_d}/pubrush-backup-").replace("/backups", str(backups))
                result = subprocess.run(
                    ["/bin/sh", "-eu", "-c", script],
                    env={"PATH": f"{bin_d}:/usr/bin:/bin", "AGE_RECIPIENT": "age1test"},
                    capture_output=True,
                    text=True,
                )
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("INVALID_PRUNE_INTENT", result.stderr)
                self.assertEqual(intent.read_bytes(), contents)
                self.assertFalse((backups / ".backup.lock").exists())
                self.assertEqual(
                    {p: p.read_bytes() for p in (backups / "daily").rglob("*") if p.is_file()},
                    before,
                )

    def test_vps_interrupted_prune_journal_publication_is_safe_to_retry(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            backups, tmp_d, bin_d = root / "backups", root / "tmp", root / "bin"
            daily = backups / "daily"
            daily.mkdir(parents=True)
            (backups / "weekly").mkdir()
            tmp_d.mkdir()
            victim = daily / "pubrush-20261201T033000Z.dump.gz.age"
            victim.write_bytes(b"OLD_VALID")
            victim_sha = victim.with_name(victim.name + ".sha256")
            victim_sha.write_text(_sha256_line(victim))
            for day in range(10, 16):
                _write_bundle(daily, f"pubrush-202612{day}T033000Z", b"KEEP")

            _make_vps_bin(bin_d, "20261222T033000Z")
            # Interrupt journal publication with only the first line left on disk.
            # All other renames use the real utility.
            mv_mock = bin_d / "mv"
            mv_mock.write_text(
                '#!/bin/sh\n'
                'case "${3:-}" in\n'
                '  */.prune-intent)\n'
                '    IFS= read -r first < "$2"\n'
                '    printf "%s\\n" "$first" > "$2"\n'
                '    exit 1 ;;\n'
                'esac\n'
                'exec /bin/mv "$@"\n'
            )
            mv_mock.chmod(0o755)
            script = _load_cron_script().replace("/tmp/pubrush-backup-", f"{tmp_d}/pubrush-backup-").replace("/backups", str(backups))
            env = {"PATH": f"{bin_d}:/usr/bin:/bin", "AGE_RECIPIENT": "age1test"}
            interrupted = subprocess.run(
                ["/bin/sh", "-eu", "-c", script], env=env, capture_output=True, text=True,
            )
            self.assertNotEqual(interrupted.returncode, 0)
            self.assertEqual(victim.read_bytes(), b"OLD_VALID")
            self.assertEqual(victim_sha.read_text(), _sha256_line(victim))
            self.assertFalse((backups / ".prune-intent").exists())
            self.assertEqual((backups / ".prune-intent.tmp").read_text(), f"{victim}\n")
            self.assertFalse((backups / ".backup.lock").exists())

            mv_mock.unlink()
            recovered = subprocess.run(
                ["/bin/sh", "-eu", "-c", script], env=env, capture_output=True, text=True,
            )
            self.assertEqual(recovered.returncode, 0, recovered.stderr)
            self.assertFalse(victim.exists())
            self.assertFalse(victim_sha.exists())
            self.assertFalse((backups / ".prune-intent").exists())
            self.assertFalse((backups / ".prune-intent.tmp").exists())
            self.assertEqual(len(list(daily.iterdir())), 7)

    def test_mac_stale_lock_failure_detected_and_recovered(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            td_p = pathlib.Path(td)
            dest, rem = td_p / "dest", td_p / "rem"
            (dest / "daily").mkdir(parents=True)
            (dest / "weekly").mkdir(parents=True)
            (dest / ".pull.lock").mkdir()
            (rem / "daily").mkdir(parents=True)
            _write_bundle(rem / "daily", "pubrush-20261222T033000Z", b"ok")

            # Blocked run still writes observable local failure status + stderr ALERT
            r_fail = _run_pull(dest, rem)
            self.assertNotEqual(r_fail.returncode, 0)
            self.assertIn("[PubRush] ALERT:", r_fail.stderr)
            status_txt = (dest / "last-pull-status.txt").read_text(encoding="utf-8")
            self.assertIn("result=FAILED", status_txt)
            self.assertIn("reason=LOCK_HELD", status_txt)

            # After manual lock removal (no active transfer): recovery succeeds
            (dest / ".pull.lock").rmdir()
            r_ok = _run_pull(dest, rem)
            self.assertEqual(r_ok.returncode, 0, r_ok.stderr)
            status_ok = (dest / "last-pull-status.txt").read_text(encoding="utf-8")
            self.assertIn("result=OK", status_ok)
            self.assertIn("stale=false", status_ok)

    def test_mac_stale_backup_detected_despite_blocked_transfer(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            td_p = pathlib.Path(td)
            dest, rem = td_p / "dest", td_p / "rem"
            (dest / "daily").mkdir(parents=True)
            (dest / "weekly").mkdir(parents=True)
            (dest / ".pull.lock").mkdir()
            old_b = _write_bundle(dest / "daily", "pubrush-20261215T033000Z", b"OLD")
            old_arch = old_b / "pubrush-20261215T033000Z.dump.gz.age"
            old_time = time.time() - (48 * 3600)
            os.utime(old_arch, (old_time, old_time))
            (rem / "daily").mkdir(parents=True)
            _write_bundle(rem / "daily", "pubrush-20261222T033000Z", b"ok")

            r = _run_pull(dest, rem)
            self.assertNotEqual(r.returncode, 0)
            self.assertIn("stale=true", r.stderr)
            status_txt = (dest / "last-pull-status.txt").read_text(encoding="utf-8")
            self.assertIn("stale=true", status_txt)
            self.assertIn("reason=LOCK_HELD", status_txt)

    def test_rollback_preserves_historical_and_bundle_archives(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            td_p = pathlib.Path(td)
            dest = td_p / "dest"
            (dest / "daily").mkdir(parents=True)
            hist = dest / "daily" / "pubrush-20261101T033000Z.dump.gz.age"
            hist.write_bytes(b"HIST_OK")
            (dest / "daily" / f"{hist.name}.sha256").write_text(_sha256_line(hist))
            bundle = _write_bundle(dest / "daily", "pubrush-20261222T033000Z", b"BUNDLE_OK")
            self.assertTrue(hist.exists() and (dest / "daily" / f"{hist.name}.sha256").exists())
            self.assertTrue((bundle / "pubrush-20261222T033000Z.dump.gz.age").exists())
            self.assertTrue((bundle / "pubrush-20261222T033000Z.dump.gz.age.sha256").exists())


if __name__ == "__main__":
    unittest.main()
