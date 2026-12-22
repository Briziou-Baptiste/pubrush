import pathlib
import unittest
import yaml

ROOT = pathlib.Path(__file__).resolve().parents[2]


class TestBetaConfig(unittest.TestCase):
    def test_beta_private_in_both_configmaps_preserves_ors(self):
        for filename, ors in (("pubrush-config.yaml", "false"), ("production/pubrush-config.yaml", "true")):
            with self.subTest(filename=filename):
                config = yaml.safe_load((ROOT / filename).read_text())
                self.assertEqual(config["metadata"]["name"], "pubrush-config")
                self.assertEqual(config["data"]["BETA_INVITE_ONLY"], "true")
                self.assertEqual(config["data"]["OPENROUTESERVICE_ENABLED"], ors)

    def test_backend_reads_beta_and_ors_from_configmap(self):
        manifests = yaml.safe_load_all((ROOT / "backend-deployment.yaml").read_text())
        manifest = next(item for item in manifests if item["kind"] == "Deployment")
        container = manifest["spec"]["template"]["spec"]["containers"][0]
        env = {item["name"]: item for item in container["env"]}
        for key in ("BETA_INVITE_ONLY", "OPENROUTESERVICE_ENABLED"):
            ref = env[key]["valueFrom"]["configMapKeyRef"]
            self.assertEqual((ref["name"], ref["key"]), ("pubrush-config", key))
        self.assertEqual(env["ENVIRONMENT"]["value"], "production")
