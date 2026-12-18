"""Offline execution of the real operational scripts and CI deployment body.

Run: python3 -m unittest discover -s pubrush-k8s/monopod/tests -v
Requires PyYAML for workflow/manifest syntax checks, not for production scripts.
Every kubectl/docker invocation is intercepted in a temporary directory.
"""

import copy
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest

import yaml


ROOT = Path(__file__).resolve().parents[3]
SCRIPTS = ROOT / "pubrush-k8s/monopod"
OLD = "docker.io/pubrush/backend@sha256:" + "b" * 64
OLD_MIGRATION = "docker.io/pubrush/backend@sha256:" + "c" * 64
NEW = "baptistebriziou/pubrush-backend@sha256:" + "a" * 64
NEW_MIGRATION = "baptistebriziou/pubrush-backend@sha256:" + "d" * 64


FAKE = r'''#!/usr/bin/env python3
import copy, json, os, sys
from pathlib import Path
import yaml
p=Path(os.environ["MOCK_ROOT"])/"cluster.json"
s=json.loads(p.read_text())
raw=sys.argv[1:]
args=[]
context=None
namespace=None
i=0
while i < len(raw):
    if raw[i].startswith("--context="): context=raw[i].split("=",1)[1]
    elif raw[i] == "--context": context=raw[i+1]; i+=1
    elif raw[i] in ("-n","--namespace"): namespace=raw[i+1]; i+=1
    else: args.append(raw[i])
    i+=1
s["calls"].append({"args":args,"context":context,"namespace":namespace})
def save(): p.write_text(json.dumps(s))
def output(value): save(); print(json.dumps(value)); sys.exit(0)
def ready_pod(n):
    ns=s["namespace"]["metadata"]["name"]
    return {"metadata":{"name":f"backend-{n}","uid":f"uid-{n}","namespace":ns},
      "status":{"podIP":f"10.0.0.{n+1}","conditions":[{"type":"Ready","status":"True"}],
      "containerStatuses":[{"name":"backend","imageID":s["deployment"]["spec"]["template"]["spec"]["containers"][0]["image"] if "@" in s["deployment"]["spec"]["template"]["spec"]["containers"][0]["image"] else os.environ["OLD"]}],
      "initContainerStatuses":[{"name":"migration","imageID":s["deployment"]["spec"]["template"]["spec"]["initContainers"][0]["image"] if "@" in s["deployment"]["spec"]["template"]["spec"]["initContainers"][0]["image"] else os.environ["OLD_MIGRATION"]}]}}
def reconcile():
    s["pods"]={"items":[ready_pod(i) for i in range(s["deployment"]["spec"]["replicas"])]}
    s["endpoints"]={"subsets":[{"addresses":[{"ip":v["status"]["podIP"],"targetRef":{"kind":"Pod","name":v["metadata"]["name"],"uid":v["metadata"]["uid"],"namespace":v["metadata"]["namespace"]}} for v in s["pods"]["items"]]}]}
pattern=os.environ.get("MOCK_FAIL", "")
if pattern and pattern in " ".join(args) and (not os.environ.get("MOCK_FAIL_AFTER_MUTATION") or s["mutations"]):
    remaining=s.setdefault("failure_remaining",int(os.environ.get("MOCK_FAIL_TIMES","1000")))
    if remaining:
        s["failure_remaining"]-=1; save(); print("simulated kubectl error",file=sys.stderr); sys.exit(42)
if args[:2] == ["config","view"]: output(s["config"])
if context != "default" or namespace != s["namespace"]["metadata"]["name"]:
    save(); print("unsafe/missing explicit target",file=sys.stderr); sys.exit(43)
if args[0] == "get":
    kind=args[1]
    key={"namespace":"namespace","deployment":"deployment","hpa":"hpa","pods":"pods","endpoints":"endpoints"}[kind]
    if kind=="hpa" and args[2]=="pubrush-web-hpa": key="web_hpa"
    value=copy.deepcopy(s[key])
    fault=os.environ.get("MOCK_BAD", "") if s["mutations"] else ""
    if key=="pods":
        if fault=="zero-ready":
            for v in value["items"]: v["status"]["conditions"][0]["status"]="False"
        if fault in ("extra-ready","pending-extra"): value["items"].append(ready_pod(8))
        if fault=="pending-extra": value["items"][-1]["status"]["conditions"][0]["status"]="False"
        if fault in ("terminating","terminating-once"):
            if fault=="terminating" or not s.get("termination_seen"):
                pod=ready_pod(7); pod["metadata"]["deletionTimestamp"]="2026-10-24T00:00:00Z"; value["items"].append(pod)
                s["termination_seen"]=True
    if key=="endpoints" and fault:
        addresses=value["subsets"][0]["addresses"]
        if fault=="wrong-endpoint": addresses[0]["ip"]="10.8.8.8"
        if fault=="wrong-uid": addresses[0]["targetRef"]["uid"]="stale-pod"
        if fault=="not-ready-endpoint": value["subsets"][0]["notReadyAddresses"]=[addresses[0]]
        if fault=="no-endpoint": value["subsets"]=[]
    if key=="hpa" and fault=="wrong-hpa": value["spec"]["maxReplicas"]=5
    if key=="deployment" and fault=="wrong-strategy": value["spec"]["strategy"]={"type":"RollingUpdate"}
    output(value)
if args[0]=="patch":
    kind=args[1]; name=args[2]
    if name not in ("pubrush-backend","pubrush-backend-hpa"): sys.exit(44)
    if "--patch-file" in args: patch=yaml.safe_load(Path(args[args.index("--patch-file")+1]).read_text())
    else: patch=json.loads(args[args.index("--patch")+1])
    obj=s["deployment" if kind=="deployment" else "hpa"]
    if "--type=json" in args:
        assert patch[0]["op"]=="replace" and patch[0]["path"]=="/spec"
        obj["spec"]=patch[0]["value"]
    else:
        def merge(target,changes):
            for key,value in changes.items():
                if value is None: target.pop(key,None)
                elif isinstance(value,dict): merge(target.setdefault(key,{}),value)
                else: target[key]=value
        merge(obj,patch)
    s["mutations"]+=1; reconcile(); save(); print("patched"); sys.exit(0)
if args[:2]==["set","image"]:
    assert args[2]=="deployment/pubrush-backend"
    for pair in args[3:]:
        name,image=pair.split("=",1)
        group="containers" if name=="backend" else "initContainers"
        s["deployment"]["spec"]["template"]["spec"][group][0]["image"]=image
    s["mutations"]+=1; reconcile(); save(); print("images set"); sys.exit(0)
if args[:2]==["rollout","status"]: reconcile(); save(); print("rollout complete"); sys.exit(0)
save(); print("unexpected kubectl command: "+repr(args),file=sys.stderr); sys.exit(45)
'''

DOCKER = r'''#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
p=Path(os.environ["MOCK_ROOT"])/"cluster.json"
s=json.loads(p.read_text()); s.setdefault("docker_calls",[]).append(sys.argv[1:]); p.write_text(json.dumps(s))
sys.exit(1 if os.environ.get("MOCK_DOCKER_FAIL") else 0)
'''


class DeploymentScripts(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name)
        self.backups = self.path / "backups"
        self.bin = self.path / "bin"
        self.bin.mkdir()
        for name, content in (("kubectl", FAKE), ("docker", DOCKER), ("sleep", "#!/usr/bin/env bash\nexit 0\n")):
            file = self.bin / name
            file.write_text(content)
            file.chmod(0o755)
        self.env = dict(os.environ, PATH=str(self.bin) + os.pathsep + os.environ["PATH"],
                        MOCK_ROOT=str(self.path), PUBRUSH_BACKUP_DIR=str(self.backups),
                        RUNNER_TEMP=str(self.path), OLD=OLD, OLD_MIGRATION=OLD_MIGRATION,
                        PYTHONDONTWRITEBYTECODE="1")
        self.cluster = self.path / "cluster.json"
        self.reset()

    def reset(self, replicas=3, strategy=None, namespace="default"):
        strategy = strategy or {"type": "RollingUpdate", "rollingUpdate": {"maxSurge": "50%", "maxUnavailable": 2}}
        metadata = {"namespace": namespace}
        state = {
            "deployment": {"kind": "Deployment", "metadata": dict(metadata, name="pubrush-backend"),
                           "spec": {"replicas": replicas, "strategy": strategy,
                                    "template": {"spec": {"containers": [{"name": "backend", "image": "pubrush/backend:latest", "env": [{"name": "KEEP", "value": "yes"}]}],
                                                          "initContainers": [{"name": "migration", "image": "pubrush/migration:latest", "command": ["alembic", "upgrade", "head"]}]}}}},
            "hpa": {"apiVersion": "autoscaling/v2", "kind": "HorizontalPodAutoscaler",
                    "metadata": dict(metadata, name="pubrush-backend-hpa"),
                    "spec": {"minReplicas": 2, "maxReplicas": 7,
                             "scaleTargetRef": {"apiVersion": "apps/v1", "kind": "Deployment", "name": "pubrush-backend"},
                             "metrics": [{"type": "Resource", "resource": {"name": "cpu", "target": {"type": "Utilization", "averageUtilization": 63}}}],
                             "behavior": {"scaleDown": {"stabilizationWindowSeconds": 420}}}},
            "web_hpa": {"spec": {"minReplicas": 2, "maxReplicas": 4, "metrics": ["do-not-touch"]}},
            "namespace": {"metadata": {"name": namespace, "uid": "production-namespace-uid"}},
            "config": {"contexts": [{"name": "default", "context": {"cluster": "default"}}],
                       "clusters": [{"name": "default", "cluster": {"server": "https://127.0.0.1:6443"}}]},
            "calls": [], "mutations": 0, "pods": {"items": []}, "endpoints": {"subsets": []},
        }
        self.save(state)
        # Reconcile through the simulator, not a real Kubernetes connection.
        self.invoke_fake("rollout", "status", "deployment/pubrush-backend", namespace=namespace)
        state = self.read()
        state["calls"] = []
        self.save(state)

    def save(self, value):
        self.cluster.write_text(json.dumps(value))

    def read(self):
        return json.loads(self.cluster.read_text())

    def invoke_fake(self, *args, namespace="default"):
        subprocess.run([str(self.bin / "kubectl"), "--context=default", "-n", namespace, *args],
                       env=self.env, check=True, capture_output=True, text=True)

    def run_script(self, name, *args, ok=True, env=None):
        result = subprocess.run(["bash", str(SCRIPTS / name), *args], cwd=ROOT,
                                env=dict(self.env, **(env or {})), capture_output=True, text=True, timeout=15)
        if ok:
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        else:
            self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        return result

    def activate(self, *args):
        self.run_script("switch-to-monopod.sh", *args)
        return self.backups / "latest_pre_monopod_backup.env"

    def snapshot(self):
        return json.loads((self.backups / "latest_pre_monopod_backup.env").read_text())

    def bad_snapshot(self, change):
        state = self.snapshot()
        change(state)
        file = self.path / "bad.json"
        file.write_text(json.dumps(state))
        return str(file)

    def test_activation_zero_terminating_and_zero_not_ready(self):
        web = self.read()["web_hpa"]
        self.activate()
        state = self.read()
        self.assertEqual(state["deployment"]["spec"]["strategy"], {"type": "Recreate"})
        self.assertEqual(state["deployment"]["spec"]["replicas"], 1)
        self.assertEqual((state["hpa"]["spec"]["minReplicas"], state["hpa"]["spec"]["maxReplicas"]), (1, 1))
        self.assertEqual(state["web_hpa"], web)

    def test_repeated_activation_preserves_original_baseline(self):
        self.activate()
        baseline = self.snapshot()
        self.activate()
        self.assertEqual(self.snapshot(), baseline)
        self.assertEqual(baseline["deployment"]["replicas"], 3)

    def test_waits_for_terminating_pod(self):
        self.run_script("switch-to-monopod.sh", env={"MOCK_BAD": "terminating-once"})
        self.assertTrue(self.read()["termination_seen"])

    def test_convergence_rejects_every_invalid_invariant(self):
        for fault in ("zero-ready", "extra-ready", "pending-extra", "wrong-endpoint", "wrong-uid",
                      "not-ready-endpoint", "no-endpoint", "wrong-hpa", "wrong-strategy", "terminating"):
            with self.subTest(fault=fault):
                self.reset()
                self.run_script("switch-to-monopod.sh", ok=False, env={"MOCK_BAD": fault})

    def test_real_kubectl_read_errors_abort_before_mutation(self):
        for command in ("config view", "get namespace", "get deployment", "get hpa", "get pods"):
            with self.subTest(command=command):
                self.reset()
                self.run_script("switch-to-monopod.sh", ok=False, env={"MOCK_FAIL": command})
                self.assertEqual(self.read()["mutations"], 0)

    def test_real_kubectl_errors_in_convergence_are_not_hidden(self):
        for command in ("get pods", "get endpoints", "rollout status", "get deployment", "get hpa"):
            with self.subTest(command=command):
                self.reset()
                self.run_script("switch-to-monopod.sh", ok=False,
                                env={"MOCK_FAIL": command, "MOCK_FAIL_AFTER_MUTATION": "1"})

    def test_mutation_failure_aborts(self):
        self.run_script("switch-to-monopod.sh", ok=False, env={"MOCK_FAIL": "patch hpa"})
        self.assertEqual(self.read()["mutations"], 0)

    def test_wrong_cluster_aborts(self):
        state = self.read()
        state["config"]["contexts"][0]["context"]["cluster"] = "other"
        self.save(state)
        self.run_script("switch-to-monopod.sh", ok=False)
        self.assertEqual(self.read()["mutations"], 0)

    def test_explicit_non_default_namespace_is_respected(self):
        self.reset(namespace="production")
        self.activate("--namespace", "production")
        self.assertEqual(self.snapshot()["target"]["namespace"], "production")
        self.assertTrue(all(c["namespace"] == "production" for c in self.read()["calls"] if c["args"][0] != "config"))

    def test_restore_exact_parameters_without_old_images_or_web_changes(self):
        before = self.read()
        statefile = self.activate()
        current = self.read()
        current["deployment"]["spec"]["template"]["spec"]["containers"][0]["image"] = NEW
        current["deployment"]["spec"]["template"]["spec"]["initContainers"][0]["image"] = NEW
        current["hpa"]["spec"]["extraToRemove"] = True
        self.save(current)
        template = copy.deepcopy(current["deployment"]["spec"]["template"])
        self.run_script("restore-multipod.sh", "--from-env", str(statefile))
        restored = self.read()
        self.assertEqual(restored["deployment"]["spec"]["replicas"], before["deployment"]["spec"]["replicas"])
        self.assertEqual(restored["deployment"]["spec"]["strategy"], before["deployment"]["spec"]["strategy"])
        self.assertEqual(restored["hpa"]["spec"], before["hpa"]["spec"])
        self.assertEqual(restored["deployment"]["spec"]["template"], template)
        self.assertEqual(restored["web_hpa"], before["web_hpa"])

    def test_restore_saved_recreate(self):
        self.reset(replicas=1, strategy={"type": "Recreate"})
        state = self.read()
        state["hpa"]["spec"].update(minReplicas=1, maxReplicas=1)
        self.save(state)
        file = self.activate()
        self.run_script("restore-multipod.sh", "--from-env", str(file))
        self.assertEqual(self.read()["deployment"]["spec"]["strategy"], {"type": "Recreate"})

    def test_restore_requires_explicit_snapshot(self):
        self.run_script("restore-multipod.sh", ok=False)
        self.assertEqual(self.read()["mutations"], 0)

    def test_snapshot_target_contradictions_are_rejected_by_both_consumers(self):
        self.activate()
        for key in ("context", "namespace", "cluster", "namespace_uid", "server"):
            for script in ("restore-multipod.sh", "rollback-backend.sh"):
                with self.subTest(key=key, script=script):
                    file = self.bad_snapshot(lambda s: s["target"].__setitem__(key, "other"))
                    mutations = self.read()["mutations"]
                    self.run_script(script, "--from-env", file, ok=False)
                    self.assertEqual(self.read()["mutations"], mutations)

    def test_invalid_and_executable_backups_never_execute(self):
        self.activate()
        marker = self.path / "must-not-exist"
        for payload in ("not json", f'TARGET_CONTEXT="$(touch {marker})"', '{"version":1,"version":2}', '{}'):
            for script in ("restore-multipod.sh", "rollback-backend.sh"):
                with self.subTest(payload=payload, script=script):
                    file = self.path / "invalid.env"
                    file.write_text(payload)
                    count = self.read()["mutations"]
                    self.run_script(script, "--from-env", str(file), ok=False)
                    self.assertEqual(self.read()["mutations"], count)
        self.assertFalse(marker.exists())

    def test_invalid_resource_and_strategy_backups_rejected(self):
        self.activate()
        changes = (lambda s: s["hpa"]["metadata"].__setitem__("name", "pubrush-web-hpa"),
                   lambda s: s["hpa"]["metadata"].__setitem__("namespace", "elsewhere"),
                   lambda s: s["hpa"]["spec"]["scaleTargetRef"].__setitem__("name", "pubrush-web"),
                   lambda s: s["deployment"].__setitem__("replicas", -1),
                   lambda s: s["deployment"]["strategy"].__setitem__("type", "invalid"),
                   lambda s: s["deployment"].__setitem__("template", {}),
                   lambda s: s["images"].__setitem__("backend", "pubrush/backend:latest"))
        for change in changes:
            file = self.bad_snapshot(change)
            count = self.read()["mutations"]
            self.run_script("restore-multipod.sh", "--from-env", file, ok=False)
            self.assertEqual(self.read()["mutations"], count)

    def test_missing_snapshot_aborts(self):
        for script in ("restore-multipod.sh", "rollback-backend.sh"):
            self.run_script(script, "--from-env", str(self.path / "missing.json"), ok=False)
        self.assertEqual(self.read()["mutations"], 0)

    def test_rollback_restores_distinct_digests_and_keeps_monopod(self):
        file = self.activate()
        self.run_script("rollback-backend.sh", "--from-env", str(file))
        spec = self.read()["deployment"]["spec"]
        self.assertEqual(spec["template"]["spec"]["containers"][0]["image"], OLD)
        self.assertEqual(spec["template"]["spec"]["initContainers"][0]["image"], OLD_MIGRATION)
        self.assertEqual(spec["strategy"], {"type": "Recreate"})
        self.assertEqual(spec["replicas"], 1)

    def test_rollback_possible_without_ready_pod(self):
        file = self.activate()
        state = self.read()
        state["pods"]["items"][0]["status"]["conditions"][0]["status"] = "False"
        state["endpoints"] = {"subsets": []}
        self.save(state)
        self.run_script("rollback-backend.sh", "--from-env", str(file))

    def test_rollback_rejects_mutable_reference_and_multipod_target(self):
        self.activate()
        count = self.read()["mutations"]
        self.run_script("rollback-backend.sh", "--image", "pubrush/backend:latest", ok=False)
        self.assertEqual(self.read()["mutations"], count)
        self.reset()
        self.run_script("rollback-backend.sh", "--image", OLD, ok=False)
        self.assertEqual(self.read()["mutations"], 0)

    def test_restore_kubectl_failure_aborts(self):
        file = self.activate()
        count = self.read()["mutations"]
        self.run_script("restore-multipod.sh", "--from-env", str(file), ok=False,
                        env={"MOCK_FAIL": "get hpa"})
        self.assertEqual(self.read()["mutations"], count)

    def test_rollback_kubectl_failure_aborts(self):
        file = self.activate()
        count = self.read()["mutations"]
        self.run_script("rollback-backend.sh", "--from-env", str(file), ok=False,
                        env={"MOCK_FAIL": "set image"})
        self.assertEqual(self.read()["mutations"], count)

    def test_rollback_image_keep_migration_preserves_deployment_digest_and_monopod(self):
        self.activate()
        state = self.read()
        state["deployment"]["spec"]["template"]["spec"]["containers"][0]["image"] = NEW
        state["deployment"]["spec"]["template"]["spec"]["initContainers"][0]["image"] = NEW_MIGRATION
        self.save(state)
        self.invoke_fake("rollout", "status", "deployment/pubrush-backend")

        self.run_script("rollback-backend.sh", "--image", OLD, "--keep-migration")

        after = self.read()
        spec = after["deployment"]["spec"]
        self.assertEqual(spec["template"]["spec"]["containers"][0]["image"], OLD)
        self.assertEqual(spec["template"]["spec"]["initContainers"][0]["image"], NEW_MIGRATION)
        self.assertEqual(spec["strategy"], {"type": "Recreate"})
        self.assertEqual(spec["replicas"], 1)
        self.assertEqual((after["hpa"]["spec"]["minReplicas"], after["hpa"]["spec"]["maxReplicas"]), (1, 1))

    def test_rollback_image_keep_migration_resolves_from_pod_image_id(self):
        self.activate()
        state = self.read()
        state["deployment"]["spec"]["template"]["spec"]["containers"][0]["image"] = NEW
        state["deployment"]["spec"]["template"]["spec"]["initContainers"][0]["image"] = "baptistebriziou/pubrush-backend:latest"
        state["pods"]["items"][0]["status"]["initContainerStatuses"][0]["imageID"] = "docker-pullable://" + NEW_MIGRATION
        self.save(state)

        self.run_script("rollback-backend.sh", "--image", OLD, "--keep-migration")

        after = self.read()
        spec = after["deployment"]["spec"]
        self.assertEqual(spec["template"]["spec"]["containers"][0]["image"], OLD)
        self.assertEqual(spec["template"]["spec"]["initContainers"][0]["image"], NEW_MIGRATION)
        self.assertEqual(spec["strategy"], {"type": "Recreate"})
        self.assertEqual(spec["replicas"], 1)
        self.assertEqual((after["hpa"]["spec"]["minReplicas"], after["hpa"]["spec"]["maxReplicas"]), (1, 1))

    def test_rollback_from_env_keep_migration_preserves_active_migration_digest(self):
        file = self.activate()
        state = self.read()
        state["deployment"]["spec"]["template"]["spec"]["containers"][0]["image"] = NEW
        state["deployment"]["spec"]["template"]["spec"]["initContainers"][0]["image"] = NEW_MIGRATION
        self.save(state)
        self.invoke_fake("rollout", "status", "deployment/pubrush-backend")

        self.run_script("rollback-backend.sh", "--from-env", str(file), "--keep-migration")

        after = self.read()
        spec = after["deployment"]["spec"]
        self.assertEqual(spec["template"]["spec"]["containers"][0]["image"], OLD)
        self.assertEqual(spec["template"]["spec"]["initContainers"][0]["image"], NEW_MIGRATION)
        self.assertEqual(spec["strategy"], {"type": "Recreate"})
        self.assertEqual(spec["replicas"], 1)
        self.assertEqual((after["hpa"]["spec"]["minReplicas"], after["hpa"]["spec"]["maxReplicas"]), (1, 1))

    def test_rollback_rejects_keep_migration_with_migration_image(self):
        file = self.activate()
        count = self.read()["mutations"]
        self.run_script(
            "rollback-backend.sh", "--image", OLD, "--keep-migration", "--migration-image", NEW_MIGRATION, ok=False
        )
        self.assertEqual(self.read()["mutations"], count)
        self.run_script(
            "rollback-backend.sh", "--from-env", str(file), "--migration-image", NEW_MIGRATION, "--keep-migration",
            ok=False,
        )
        self.assertEqual(self.read()["mutations"], count)

    def test_rollback_keep_migration_aborts_when_migration_image_unresolvable(self):
        self.activate()
        state = self.read()
        state["deployment"]["spec"]["template"]["spec"]["initContainers"][0]["image"] = "pubrush/migration:latest"
        state["pods"]["items"][0]["status"]["conditions"][0]["status"] = "False"
        self.save(state)
        count = self.read()["mutations"]
        self.run_script("rollback-backend.sh", "--image", OLD, "--keep-migration", ok=False)
        self.assertEqual(self.read()["mutations"], count)

        state = self.read()
        state["pods"]["items"][0]["status"]["conditions"][0]["status"] = "True"
        state["pods"]["items"][0]["status"]["initContainerStatuses"][0]["imageID"] = "pubrush/migration:latest"
        self.save(state)
        self.run_script("rollback-backend.sh", "--image", OLD, "--keep-migration", ok=False)
        self.assertEqual(self.read()["mutations"], count)

        self.reset()
        self.run_script("rollback-backend.sh", "--image", OLD, "--keep-migration", ok=False)
        self.assertEqual(self.read()["mutations"], 0)

    def test_rollback_help_includes_keep_migration(self):
        res = self.run_script("rollback-backend.sh", "--help")
        self.assertIn("--keep-migration", res.stdout)
        self.assertIn("--migration-image", res.stdout)

    def test_ci_only_expected_events_and_jobs(self):
        workflow = yaml.safe_load((ROOT / ".github/workflows/deploy.yml").read_text())
        self.assertEqual(set(workflow["on"]), {"pull_request", "push", "workflow_dispatch"})
        self.assertEqual(workflow["on"]["pull_request"], {"branches": ["main"]})
        self.assertEqual(workflow["on"]["push"], {"branches": ["main"]})
        dispatch_inputs = workflow["on"]["workflow_dispatch"]["inputs"]
        self.assertEqual(set(dispatch_inputs), {"publish_mobile_preview"})
        self.assertEqual(dispatch_inputs["publish_mobile_preview"]["type"], "boolean")
        self.assertIs(dispatch_inputs["publish_mobile_preview"]["default"], False)
        self.assertEqual(
            set(workflow["jobs"]),
            {
                "detect-mobile-changes",
                "run-backend-tests",
                "invite-postgresql",
                "run-mobile-typecheck",
                "run-web-typecheck",
                "deploy-mobile-test",
            },
        )
        self.assertEqual(workflow["permissions"], {"contents": "read"})
        invite_job = workflow["jobs"]["invite-postgresql"]
        self.assertEqual(invite_job["if"], "github.event_name == 'pull_request'")
        self.assertNotIn("ports", invite_job["services"]["postgres"])
        self.assertEqual(invite_job["services"]["postgres"]["image"], "postgres:15-alpine")
        # detect-mobile-changes must perform a full checkout so merge/multi-commit diffs resolve
        detect_job = workflow["jobs"]["detect-mobile-changes"]
        checkout_steps = [s for s in detect_job["steps"] if s.get("uses") == "actions/checkout@v4"]
        self.assertEqual(len(checkout_steps), 1)
        self.assertEqual(checkout_steps[0].get("with", {}).get("fetch-depth"), 0)
        self.assertTrue(
            any("python3 .github/scripts/check_mobile_deploy.py" in s.get("run", "") for s in detect_job["steps"])
        )
        # deploy-mobile-test must only run on main for eligible push/manual triggers after all validations
        mobile_job = workflow["jobs"]["deploy-mobile-test"]
        self.assertEqual(
            set(mobile_job["needs"]),
            {"detect-mobile-changes", "run-backend-tests", "run-mobile-typecheck", "run-web-typecheck"},
        )
        self.assertEqual(
            mobile_job["if"],
            "(github.event_name == 'push' || github.event_name == 'workflow_dispatch') && "
            "github.ref == 'refs/heads/main' && "
            "needs.detect-mobile-changes.outputs.should_deploy_mobile == 'true'",
        )

    def test_ci_python_version_aligned_with_production_dockerfile(self):
        workflow = yaml.safe_load((ROOT / ".github/workflows/deploy.yml").read_text())
        dockerfile = (ROOT / "backend/Dockerfile").read_text()
        docker_versions = set(re.findall(r"^FROM\s+python:(\d+\.\d+)-slim", dockerfile, flags=re.MULTILINE))
        self.assertEqual(docker_versions, {"3.11"})
        setup_python_steps = [
            s for s in workflow["jobs"]["run-backend-tests"]["steps"] if s.get("uses") == "actions/setup-python@v5"
        ]
        self.assertEqual(len(setup_python_steps), 1)
        self.assertEqual(setup_python_steps[0]["with"]["python-version"], "3.11")

    def test_ci_preserves_expo_preview_configuration_invariants(self):
        workflow = yaml.safe_load((ROOT / ".github/workflows/deploy.yml").read_text())
        mobile_job = workflow["jobs"]["deploy-mobile-test"]
        expo_steps = [s for s in mobile_job["steps"] if s.get("uses") == "expo/expo-github-action@v8"]
        self.assertEqual(len(expo_steps), 1)
        self.assertEqual(expo_steps[0]["with"]["token"], "${{ secrets.EXPO_TOKEN }}")
        publish_steps = [s for s in mobile_job["steps"] if "eas update" in s.get("run", "")]
        self.assertEqual(len(publish_steps), 1)
        self.assertEqual(publish_steps[0]["env"]["EXPO_PUBLIC_API_URL"], "https://api.pubrush.com")
        self.assertEqual(publish_steps[0]["env"]["EXPO_PUBLIC_WEB_URL"], "https://pubrush.com/photo-capture")
        self.assertIn("--branch preview --environment preview", publish_steps[0]["run"])
        self.assertIn("--platform ios --non-interactive", publish_steps[0]["run"])
        self.assertIn("--platform android --non-interactive", publish_steps[0]["run"])
        self.assertTrue(
            any("eas branch:view preview --non-interactive" in s.get("run", "") for s in mobile_job["steps"])
        )
        app_json = json.loads((ROOT / "mobile/app.json").read_text())
        eas_json = json.loads((ROOT / "mobile/eas.json").read_text())
        self.assertEqual(app_json["expo"]["owner"], "pubrush-tester")
        self.assertEqual(app_json["expo"]["extra"]["eas"]["projectId"], "dd7be54d-4672-4fed-b273-1d72d0fc2d15")
        self.assertEqual(app_json["expo"]["runtimeVersion"], {"policy": "appVersion"})
        self.assertEqual(eas_json["build"]["preview"]["channel"], "preview")

    def test_ci_mobile_delivery_path_classification(self):
        import importlib.util

        spec = importlib.util.spec_from_file_location(
            "check_mobile_deploy", ROOT / ".github/scripts/check_mobile_deploy.py"
        )
        module = importlib.util.module_from_spec(spec)
        assert spec.loader is not None
        sys.modules["check_mobile_deploy"] = module
        spec.loader.exec_module(module)

        should_trigger = [
            "mobile/src/app/index.tsx",
            "mobile/app.json",
            "mobile/eas.json",
            "mobile/package.json",
            "mobile/package-lock.json",
            "mobile/assets/images/icon.png",
            "mobile/tsconfig.json",
            "mobile/metro.config.js",
            "./mobile/src/utils/timer.ts",
        ]
        should_not_trigger = [
            "docs/CURRENT_STATE.md",
            "README.md",
            "AGENTS.md",
            "GEMINI.md",
            "backend/app/main.py",
            "backend/Dockerfile",
            "web/src/app/page.tsx",
            "web/package.json",
            "pubrush-k8s/backend-deployment.yaml",
            "pubrush-k8s/monopod/tests/test_deployment_scripts.py",
            ".github/workflows/deploy.yml",
            ".github/scripts/check_mobile_deploy.py",
            "mobile/README.md",
            "mobile/docs/notes.md",
            "mobile/tests/timer-reconnect.test.cjs",
            "mobile/eslint.config.js",
            "mobile/.gitignore",
            "mobile/.vscode/settings.json",
        ]
        for path in should_trigger:
            self.assertTrue(module.is_mobile_runtime_path(path), f"Expected mobile trigger for {path}")
        for path in should_not_trigger:
            self.assertFalse(module.is_mobile_runtime_path(path), f"Expected NO mobile trigger for {path}")

    def test_ci_mobile_delivery_trigger_matrix_with_git_scenarios(self):
        import importlib.util

        script_path = ROOT / ".github/scripts/check_mobile_deploy.py"
        spec = importlib.util.spec_from_file_location("check_mobile_deploy", script_path)
        module = importlib.util.module_from_spec(spec)
        assert spec.loader is not None
        sys.modules["check_mobile_deploy"] = module
        spec.loader.exec_module(module)

        def git(repo: Path, *args: str) -> str:
            proc = subprocess.run(
                ["git", "-C", str(repo), *args],
                capture_output=True,
                text=True,
                check=True,
            )
            return proc.stdout.strip()

        def commit_files(repo: Path, files, message: str) -> str:
            for rel, content in files.items():
                target = repo / rel
                if content is None:
                    target.unlink()
                else:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_text(content)
            git(repo, "add", "-A")
            git(repo, "commit", "--allow-empty", "-m", message)
            return git(repo, "rev-parse", "HEAD")

        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            git(repo, "init", "-b", "main")
            git(repo, "config", "user.email", "ci-test@pubrush.local")
            git(repo, "config", "user.name", "CI Test")

            base = commit_files(
                repo,
                {
                    "README.md": "init\n",
                    "backend/app/main.py": "print('v1')\n",
                    "web/src/app/page.tsx": "export default function Page() { return null; }\n",
                    "mobile/src/App.tsx": "export const v = 1;\n",
                    ".github/workflows/deploy.yml": "name: ci\n",
                },
                "chore: initial commit",
            )

            # 1. Docs-only push on main -> NO deploy
            c_docs = commit_files(repo, {"docs/CURRENT_STATE.md": "updated\n"}, "docs: update state")
            res = module.evaluate_delivery(
                event_name="push", ref="refs/heads/main", before_sha=base, after_sha=c_docs, repo_dir=repo
            )
            self.assertFalse(res.should_deploy_mobile)
            self.assertEqual(res.decision, "no_mobile_runtime_changes")

            # 2. Backend + web push on main -> NO deploy
            c_be_web = commit_files(
                repo,
                {"backend/app/main.py": "print('v2')\n", "web/src/app/page.tsx": "export const x = 2;\n"},
                "feat: backend and web change",
            )
            res = module.evaluate_delivery(
                event_name="push", ref="refs/heads/main", before_sha=c_docs, after_sha=c_be_web, repo_dir=repo
            )
            self.assertFalse(res.should_deploy_mobile)

            # 3. Workflow-only push on main -> NO deploy
            c_ci = commit_files(repo, {".github/workflows/deploy.yml": "name: ci v2\n"}, "ci: update workflow")
            res = module.evaluate_delivery(
                event_name="push", ref="refs/heads/main", before_sha=c_be_web, after_sha=c_ci, repo_dir=repo
            )
            self.assertFalse(res.should_deploy_mobile)

            # 4. Mobile tests/docs-only push on main -> NO deploy
            c_mob_meta = commit_files(
                repo,
                {"mobile/README.md": "doc\n", "mobile/tests/unit.test.cjs": "test\n"},
                "test(mobile): add unit test and readme",
            )
            res = module.evaluate_delivery(
                event_name="push", ref="refs/heads/main", before_sha=c_ci, after_sha=c_mob_meta, repo_dir=repo
            )
            self.assertFalse(res.should_deploy_mobile)

            # 5. Direct mobile code push on main -> DEPLOY
            c_mob = commit_files(repo, {"mobile/src/App.tsx": "export const v = 2;\n"}, "fix(mobile): update app")
            res = module.evaluate_delivery(
                event_name="push", ref="refs/heads/main", before_sha=c_mob_meta, after_sha=c_mob, repo_dir=repo
            )
            self.assertTrue(res.should_deploy_mobile)
            self.assertEqual(res.matched_paths, ("mobile/src/App.tsx",))

            # 6. Merge commit (--no-ff) where mobile change is in earlier branch commit and tip is docs -> DEPLOY
            git(repo, "checkout", "-b", "feat/mixed-merge")
            commit_files(repo, {"mobile/app.json": '{"version":"1.0.1"}\n'}, "feat(mobile): bump config")
            commit_files(repo, {"docs/RELEASE.md": "notes\n"}, "docs: add release notes")
            git(repo, "checkout", "main")
            git(repo, "merge", "--no-ff", "feat/mixed-merge", "-m", "Merge feat/mixed-merge")
            c_merge = git(repo, "rev-parse", "HEAD")
            res = module.evaluate_delivery(
                event_name="push", ref="refs/heads/main", before_sha=c_mob, after_sha=c_merge, repo_dir=repo
            )
            self.assertTrue(res.should_deploy_mobile)
            self.assertEqual(res.matched_paths, ("mobile/app.json",))

            # 7. Multi-commit push spanning mobile + backend + docs -> DEPLOY
            commit_files(repo, {"mobile/assets/icon.png": "png\n"}, "feat(mobile): icon")
            commit_files(repo, {"backend/app/main.py": "print('v3')\n"}, "fix(backend): tweak")
            c_multi_end = commit_files(repo, {"README.md": "v3\n"}, "docs: readme")
            res = module.evaluate_delivery(
                event_name="push", ref="refs/heads/main", before_sha=c_merge, after_sha=c_multi_end, repo_dir=repo
            )
            self.assertTrue(res.should_deploy_mobile)
            self.assertEqual(res.matched_paths, ("mobile/assets/icon.png",))

            # 8. Branch modifies then reverts mobile file so net diff has no mobile change -> NO deploy
            git(repo, "checkout", "-b", "feat/self-reverted-mobile")
            commit_files(repo, {"mobile/src/App.tsx": "export const v = 99;\n"}, "wip: mobile")
            commit_files(repo, {"mobile/src/App.tsx": "export const v = 2;\n"}, "revert wip mobile")
            commit_files(repo, {"docs/NOTES.md": "only doc remains\n"}, "docs: keep doc")
            git(repo, "checkout", "main")
            git(repo, "merge", "--no-ff", "feat/self-reverted-mobile", "-m", "Merge self-reverted")
            c_self_rev = git(repo, "rev-parse", "HEAD")
            res = module.evaluate_delivery(
                event_name="push", ref="refs/heads/main", before_sha=c_multi_end, after_sha=c_self_rev, repo_dir=repo
            )
            self.assertFalse(res.should_deploy_mobile)

            # 9. Empty commit -> NO deploy
            c_empty = commit_files(repo, {}, "chore: empty commit")
            res = module.evaluate_delivery(
                event_name="push", ref="refs/heads/main", before_sha=c_self_rev, after_sha=c_empty, repo_dir=repo
            )
            self.assertFalse(res.should_deploy_mobile)

            # 10. pull_request event with mobile changes -> NO deploy
            res = module.evaluate_delivery(
                event_name="pull_request", ref="refs/pull/42/merge", before_sha=c_mob_meta, after_sha=c_mob, repo_dir=repo
            )
            self.assertFalse(res.should_deploy_mobile)

            # 11. push to non-main branch with mobile changes -> NO deploy
            res = module.evaluate_delivery(
                event_name="push", ref="refs/heads/feat/mobile", before_sha=c_mob_meta, after_sha=c_mob, repo_dir=repo
            )
            self.assertFalse(res.should_deploy_mobile)

            # 12. workflow_dispatch matrix
            res = module.evaluate_delivery(
                event_name="workflow_dispatch", ref="refs/heads/main", manual_publish="true", repo_dir=repo
            )
            self.assertTrue(res.should_deploy_mobile)
            self.assertEqual(res.decision, "manual_dispatch_main")

            res = module.evaluate_delivery(
                event_name="workflow_dispatch", ref="refs/heads/main", manual_publish="false", repo_dir=repo
            )
            self.assertFalse(res.should_deploy_mobile)
            self.assertEqual(res.decision, "manual_dispatch_not_requested")

            res = module.evaluate_delivery(
                event_name="workflow_dispatch", ref="refs/heads/feature/web-pilot-001", manual_publish="true", repo_dir=repo
            )
            self.assertFalse(res.should_deploy_mobile)
            self.assertEqual(res.decision, "ref_not_main")

            # 13. Fail-closed on zero/missing/unresolvable before_sha
            res = module.evaluate_delivery(
                event_name="push", ref="refs/heads/main", before_sha="0" * 40, after_sha=c_mob, repo_dir=repo
            )
            self.assertFalse(res.should_deploy_mobile)
            self.assertEqual(res.decision, "missing_or_zero_before_sha")

            res = module.evaluate_delivery(
                event_name="push", ref="refs/heads/main", before_sha="deadbeef" * 5, after_sha=c_mob, repo_dir=repo
            )
            self.assertFalse(res.should_deploy_mobile)
            self.assertEqual(res.decision, "unresolvable_commit_range")

            # 14. CLI writes GITHUB_OUTPUT accurately
            out_file = Path(tmp) / "github_output.txt"
            env = os.environ.copy()
            env.update({
                "EVENT_NAME": "push",
                "REF": "refs/heads/main",
                "BEFORE_SHA": c_mob_meta,
                "AFTER_SHA": c_mob,
                "MANUAL_PUBLISH": "",
                "GITHUB_OUTPUT": str(out_file),
            })
            proc = subprocess.run(
                [sys.executable, str(script_path)],
                cwd=repo,
                env=env,
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertIn("should_deploy_mobile=true", out_file.read_text())
            self.assertIn("decision=mobile_runtime_changes_detected", out_file.read_text())
            self.assertIn("mobile/src/App.tsx", proc.stdout)

            # 15. Explicit reversible pause of automatic EAS preview on push to main
            for flag in ("true", "TRUE", "1", "yes", "on"):
                res = module.evaluate_delivery(
                    event_name="push",
                    ref="refs/heads/main",
                    before_sha=c_mob_meta,
                    after_sha=c_mob,
                    pause_auto_eas_preview=flag,
                    repo_dir=repo,
                )
                self.assertFalse(res.should_deploy_mobile)
                self.assertEqual(res.decision, "auto_eas_preview_paused")

            # Non-truthy pause values preserve normal automatic mobile detection
            for flag in ("", "false", "0", "off"):
                res = module.evaluate_delivery(
                    event_name="push",
                    ref="refs/heads/main",
                    before_sha=c_mob_meta,
                    after_sha=c_mob,
                    pause_auto_eas_preview=flag,
                    repo_dir=repo,
                )
                self.assertTrue(res.should_deploy_mobile)
                self.assertEqual(res.decision, "mobile_runtime_changes_detected")

            # Manual workflow_dispatch on main remains explicitly available while auto push is paused
            res = module.evaluate_delivery(
                event_name="workflow_dispatch",
                ref="refs/heads/main",
                manual_publish="true",
                pause_auto_eas_preview="true",
                repo_dir=repo,
            )
            self.assertTrue(res.should_deploy_mobile)
            self.assertEqual(res.decision, "manual_dispatch_main")

            # CLI honors PAUSE_AUTO_EAS_PREVIEW=true in GITHUB_OUTPUT
            paused_out = Path(tmp) / "github_output_paused.txt"
            paused_env = env.copy()
            paused_env.update({
                "PAUSE_AUTO_EAS_PREVIEW": "true",
                "GITHUB_OUTPUT": str(paused_out),
            })
            subprocess.run(
                [sys.executable, str(script_path)],
                cwd=repo,
                env=paused_env,
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertIn("should_deploy_mobile=false", paused_out.read_text())
            self.assertIn("decision=auto_eas_preview_paused", paused_out.read_text())

            # Workflow wires repository variable PAUSE_AUTO_EAS_PREVIEW into detect-mobile-changes
            workflow = yaml.safe_load((ROOT / ".github/workflows/deploy.yml").read_text())
            detect_step = next(
                s for s in workflow["jobs"]["detect-mobile-changes"]["steps"]
                if s.get("id") == "detect"
            )
            self.assertEqual(
                detect_step["env"]["PAUSE_AUTO_EAS_PREVIEW"],
                "${{ vars.PAUSE_AUTO_EAS_PREVIEW }}",
            )

    def test_ci_all_workflows_are_validation_only(self):
        workflows = list((ROOT / ".github/workflows").glob("*.y*ml"))
        self.assertEqual([f.name for f in workflows], ["deploy.yml"])
        workflow = yaml.safe_load(workflows[0].read_text())
        allowed_actions = {"actions/checkout@v4", "actions/setup-python@v5", "actions/setup-node@v4", "expo/expo-github-action@v8"}
        for job_name, job in workflow["jobs"].items():
            self.assertNotIn("environment", job)
            self.assertNotIn("permissions", job)
            for step in job["steps"]:
                if "uses" in step:
                    if step["uses"] == "actions/upload-artifact@v4":
                        # Only synthetic Playwright screenshots from the isolated PR runner.
                        self.assertEqual(job_name, "run-web-typecheck")
                        self.assertEqual(step["if"], "github.event_name == 'pull_request'")
                        self.assertEqual(step["with"], {
                            "name": "pubrush-active-captures",
                            "path": "${{ runner.temp }}/pubrush-active-shots/pubrush-actif-*.png",
                            "if-no-files-found": "warn",
                            "retention-days": 7,
                        })
                    else:
                        self.assertIn(step["uses"], allowed_actions)
                if "run" in step:
                    if job_name == "deploy-mobile-test":
                        self.assertNotRegex(step["run"], r"(?i)docker|kubectl|ssh|alembic")
                    else:
                        self.assertNotRegex(step["run"], r"(?i)docker|kubectl|ssh|eas|alembic|curl|wget")
                    subprocess.run(["bash", "-n"], input=step["run"], text=True, check=True)
        # Verify no production infrastructure secrets are referenced (only EXPO_TOKEN allowed)
        workflow_text = workflows[0].read_text()
        for forbidden in ("SSH_", "DOCKERHUB_", "KUBECONFIG_"):
            self.assertNotIn(forbidden, workflow_text)

    def test_ci_installs_do_not_execute_npm_lifecycle_scripts(self):
        workflow = yaml.safe_load((ROOT / ".github/workflows/deploy.yml").read_text())
        for job_name in ("run-mobile-typecheck", "run-web-typecheck"):
            runs = [s["run"] for s in workflow["jobs"][job_name]["steps"] if "run" in s]
            installs = [r for r in runs if "npm ci" in r]
            self.assertEqual(len(installs), 1)
            self.assertIn("--ignore-scripts", installs[0])
            self.assertTrue(any("npx tsc --noEmit" in r for r in runs))

    def test_ci_runs_backend_and_offline_operational_tests(self):
        workflow = yaml.safe_load((ROOT / ".github/workflows/deploy.yml").read_text())
        runs = [s["run"] for s in workflow["jobs"]["run-backend-tests"]["steps"] if "run" in s]
        self.assertTrue(any("python -m pytest -v" in r for r in runs))
        self.assertTrue(any("python3 -m unittest discover -s pubrush-k8s/monopod/tests -v" in r for r in runs))

    def test_bash_syntax(self):
        for file in SCRIPTS.glob("*.sh"):
            subprocess.run(["bash", "-n", str(file)], check=True)


if __name__ == "__main__":
    unittest.main()
