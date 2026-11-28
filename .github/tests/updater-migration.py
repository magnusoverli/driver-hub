"""Exercise the release installer against an isolated, official v0.0.19 project.

Pass an image containing the release's Compose plugin (normally the CI build).
No live Hub, Nomad endpoint or published candidate release is required.
"""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import uuid


def run(*args, cwd=None):
    return subprocess.check_output(args, cwd=cwd, text=True).strip()


root = Path(__file__).resolve().parents[2]
previous = "ghcr.io/magnusoverli/driver-hub:v0.0.19"
candidate = "ghcr.io/magnusoverli/driver-hub:v0.0.20"
run("docker", "pull", previous)
run("docker", "pull", candidate)
digest = run("docker", "image", "inspect", "-f", "{{index .RepoDigests 0}}", previous).split("@")[1]
next_digest = run("docker", "image", "inspect", "-f", "{{index .RepoDigests 0}}", candidate).split("@")[1]
pin = previous + "@" + digest
project = "updater-test-" + uuid.uuid4().hex
with tempfile.TemporaryDirectory() as tmp:
    site = Path(tmp)
    base = site / "compose.yaml"
    original = """services:
  manager:
    image: ${DRIVER_HUB_IMAGE}
    environment:
      PORT: '8080'
    volumes:
      - data:/data
  host-route:
    image: ${DRIVER_HUB_IMAGE}
    command: [node, src/host-route-server.js]
volumes:
  data:
"""
    base.write_text(original)
    (site / ".env").write_text(f"DRIVER_HUB_IMAGE={previous}\nSITE_SETTING=kept\n")
    (site / "marker").write_text("kept")
    # Freeze the release feed at v0.0.20. Image pulls, Compose replacement and
    # verification use the real registry digest, daemon, files and containers.
    (site / "feed.mjs").write_text(f"""
globalThis.fetch = async url => Response.json(url.endsWith('/latest')
  ? {{tag_name:'v0.0.20',assets:[{{name:'managed-update.json',state:'uploaded'}}]}}
  : {{version:'v0.0.20',epoch:1,platforms:['linux/amd64','linux/arm64'],digest:'{next_digest}'}})
""")
    (site / "compose.override.yaml").write_text("services:\n  manager:\n    volumes:\n      - ./marker:/site-marker:ro\n")

    def compose(*args):
        return run("docker", "compose", "-p", project, *args, cwd=site)

    # Use the genuine rollback image/digest but give the helper the unpublished
    # code and CLI plugin. All manager traffic is over the real shared socket.
    container = run("docker", "create", sys.argv[1])
    try:
        run("docker", "cp", container + ":/usr/local/libexec/docker/cli-plugins/docker-compose", str(site / "docker-compose"))
    finally:
        run("docker", "rm", container)
    asset = site / "install-updater.py"
    run("python3", "tools/updates/package-installer.py", pin, str(asset), cwd=root)
    spec = importlib.util.spec_from_file_location("release_installer", asset)
    installer = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(installer)
    installer.UPDATER_SERVICE = installer.UPDATER_SERVICE.replace("    volumes:\n", f"""    environment:
      NODE_OPTIONS: --import=/fixture/feed.mjs
    volumes:
      - ./feed.mjs:/fixture/feed.mjs:ro
      - {root}/tools/manage-updates.mjs:/app/tools/manage-updates.mjs:ro
      - ./docker-compose:/usr/local/libexec/docker/cli-plugins/docker-compose:ro
""")
    os.chdir(site)
    try:
        compose("up", "-d", "--pull", "never")
        compose("exec", "-T", "manager", "node", "-e", "require('fs').writeFileSync('/data/update-marker','kept')")
        route_id = compose("ps", "-q", "host-route")
        installer.install()
        installer.install()  # safe to repeat
        compose("up", "-d", "--pull", "never")
        assert compose("ps", "-q", "host-route") == route_id
        assert compose("exec", "-T", "manager", "cat", "/site-marker") == "kept"
        assert (site / "compose.yaml.pre-updater").read_text() == original
        assert (site / ".env").read_text() == f"DRIVER_HUB_IMAGE={previous}\nSITE_SETTING=kept\n"
        assert json.loads(compose("config", "--format", "json"))["services"]["manager"]["image"] == previous
        def socket(path, payload=None):
            script = """const r=require('http').request({socketPath:'/run/driver-hub-update/control.sock',
              path:process.argv[1],method:process.argv[2]?'POST':'GET'},res=>{
              res.pipe(process.stdout);if(res.statusCode!==200)process.exitCode=1});r.end(process.argv[2])"""
            args = [json.dumps(payload)] if payload else []
            return json.loads(compose("exec", "-T", "updater", "node", "-e", script, path, *args))
        assert socket("/update", {"installed": "v0.0.19", "version": "v0.0.20", "digest": next_digest})["accepted"]
        deadline = time.monotonic() + 120
        while time.monotonic() < deadline:
            state = socket("/state")
            if state["phase"] not in ("downloading", "restarting", "verifying", "rollingBack"):
                break
            time.sleep(1)
        assert state["phase"] == "succeeded", state
        compose("up", "-d", "--pull", "never")
        assert compose("exec", "-T", "manager", "cat", "/site-marker") == "kept"
        assert json.loads(compose("exec", "-T", "manager", "cat", "build-info.json"))["version"] == "v0.0.20"
        assert compose("exec", "-T", "manager", "cat", "/data/update-marker") == "kept"
        assert (site / ".env").read_text() == f"DRIVER_HUB_IMAGE={candidate.split(':')[0]}@{next_digest}\nSITE_SETTING=kept\n"
        assert (site / ".env").stat().st_uid == os.getuid()
    finally:
        compose("down", "-v", "--remove-orphans")
        os.chdir(root)
