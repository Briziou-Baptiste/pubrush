import pathlib
import unittest

REPO_ROOT = pathlib.Path(__file__).resolve().parents[3]
DEFAULT_CM = REPO_ROOT / "pubrush-k8s" / "pubrush-config.yaml"
PROD_CM = REPO_ROOT / "pubrush-k8s" / "production" / "pubrush-config.yaml"
BACKEND_DEPLOY = REPO_ROOT / "pubrush-k8s" / "backend-deployment.yaml"


class TestOrsConfigConsistency(unittest.TestCase):
    def test_default_configmap_keeps_ors_disabled(self) -> None:
        text = DEFAULT_CM.read_text(encoding="utf-8")
        self.assertIn('OPENROUTESERVICE_ENABLED: "false"', text)
        self.assertNotIn("OPENROUTESERVICE_API_KEY:", text)

    def test_production_configmap_enables_ors_without_secret(self) -> None:
        text = PROD_CM.read_text(encoding="utf-8")
        self.assertIn('OPENROUTESERVICE_ENABLED: "true"', text)
        self.assertNotIn("OPENROUTESERVICE_API_KEY:", text)

    def test_backend_deployment_references_configmap_and_secret(self) -> None:
        text = BACKEND_DEPLOY.read_text(encoding="utf-8")
        self.assertIn("name: OPENROUTESERVICE_ENABLED", text)
        self.assertIn("name: pubrush-config", text)
        self.assertIn("name: OPENROUTESERVICE_API_KEY", text)
        self.assertIn("name: pubrush-secrets", text)


if __name__ == "__main__":
    unittest.main()
