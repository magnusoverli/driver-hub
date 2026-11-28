#!/usr/bin/env python3
"""Add the bundled updater to an existing Linux Compose installation, in place."""
import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

# Filled from this release's digest-pinned Compose file when publishing.
RELEASE_IMAGE = "__RELEASE_IMAGE__"
UPDATER_SERVICE = "__UPDATER_SERVICE__"


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True).strip()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def patched(text):
    manager = re.search(r"^  manager:\n(?:[ \t]+[^\n]*\n|[ \t]*\n)*", text, re.M)
    require(manager, "Expected the standard manager service in the first Compose file.")
    block = manager.group()
    for section, addition in [
        ("environment", "      DRIVER_HUB_UPDATE_SOCKET: /run/driver-hub-update/control.sock\n"),
        ("volumes", "      - update-control:/run/driver-hub-update:ro\n"),
    ]:
        header = f"    {section}:\n"
        require(block.count(header) == 1, f"Expected a standard manager {section} section.")
        block = block.replace(header, header + addition)
    text = text[:manager.start()] + block + text[manager.end():]
    require(text.count("\nvolumes:\n") == 1, "Expected a top-level volumes section.")
    require(len(re.findall(r"^services:$", text, re.M)) == 1, "Expected a top-level services section.")
    return re.sub(r"^services:\n", lambda _: "services:\n" + UPDATER_SERVICE + "\n", text, count=1, flags=re.M).replace(
        "\nvolumes:\n", "\nvolumes:\n  update-control:\n  update-state:\n", 1)


def install():
    require(re.fullmatch(r"ghcr.io/magnusoverli/driver-hub:v[\w.-]+@sha256:[0-9a-f]{64}", RELEASE_IMAGE),
            "Use install-updater.py from the release assets.")
    directory = Path.cwd()
    # Serialize installers without creating a lock file among site settings.
    lock = os.open(directory, os.O_RDONLY)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        install_in_directory(directory)
    finally:
        os.close(lock)


def install_in_directory(directory):
    ids = docker("ps", "-q", "--filter", "label=com.docker.compose.service=manager",
                 "--filter", f"label=com.docker.compose.project.working_dir={directory}").split()
    require(len(ids) == 1, "Run in the working directory of exactly one running Driver Hub project.")
    manager = json.loads(docker("inspect", ids[0]))[0]
    labels = manager["Config"]["Labels"]
    project = labels["com.docker.compose.project"]
    version = labels.get("org.opencontainers.image.version", "")
    require(re.fullmatch(r"v\d+\.\d+\.\d+", version), "An official stable manager image is required.")
    files = list(map(Path, labels["com.docker.compose.project.config_files"].split(",")))
    require(all(f.is_absolute() and f.resolve().is_relative_to(directory) and f.is_file() for f in files),
            "All active Compose files must be in the installation directory.")
    base = files[0]
    require(not base.is_symlink() and base.stat().st_uid == os.getuid(),
            "Run as the owner of the regular base Compose file.")

    def compose(*args, first=base):
        flags = [arg for path in [first, *files[1:]] for arg in ["-f", str(path)]]
        return docker("compose", "--project-directory", str(directory), "-p", project, *flags, *args)

    def config(first):
        return json.loads(compose("config", "--format", "json", first=first))

    def verified():
        probe = """const http=require('node:http');const r=http.request({socketPath:
          '/run/driver-hub-update/control.sock',path:'/preflight',method:'POST'},res=>{
          let s='';res.on('data',c=>s+=c);res.on('end',()=>{const v=JSON.parse(s);
          if(!v.ready){console.error(v.problem||'Updater unavailable');process.exitCode=1}})});
          r.end(JSON.stringify({installed:process.argv[1]}));"""
        compose("exec", "-T", "manager", "node", "-e", probe, version)

    original = base.read_text()
    backup = base.with_suffix(base.suffix + ".pre-updater")
    before = config(base)
    resuming = "updater" in before["services"]
    if resuming:
        require(backup.is_file() and original == patched(backup.read_text()),
                "An updater service already exists. Check About in Driver Hub.")
    for name in ("manager", "host-route"):
        running = json.loads(docker("inspect", compose("ps", "-q", name)))[0]
        current_hash = running["Config"]["Labels"]["com.docker.compose.config-hash"]
        matches = current_hash == compose("config", "--hash", name).split()[-1]
        if resuming and not matches:
            matches = current_hash == compose("config", "--hash", name, first=backup).split()[-1]
        require(matches, f"Reconcile unapplied {name} changes first.")
        ref = before["services"][name]["image"]
        image = json.loads(docker("image", "inspect", ref))[0]
        require(any(d.startswith("ghcr.io/magnusoverli/driver-hub@sha256:") for d in image["RepoDigests"] or []),
                "Managed updates require an official Driver Hub rollback image.")
        require(image["Id"] == running["Image"],
                f"The local {name} tag has moved. Reconcile the running release first.")
    if resuming:
        compose("up", "-d", "--wait", "--no-deps", "--pull", "never", "updater", "manager")
        verified()
        print("Updater installed and verified.")
        return
    require(not any(v.startswith("DRIVER_HUB_UPDATE_SOCKET=") for v in manager["Config"]["Env"]),
            "An existing host updater is configured; keep using it.")
    require(not {"update-control", "update-state"}.intersection(before.get("volumes", {})),
            "Updater volume names are already in use.")

    updated = patched(original)
    with tempfile.NamedTemporaryFile(dir=base.parent, prefix=".updater-", suffix=".yaml", mode="w") as preview:
        preview.write(updated)
        preview.flush()
        after = config(Path(preview.name))
        # Reject overrides that shadow the socket, helper image or data mounts.
        helper = after["services"].pop("updater")
        require(helper["image"] == RELEASE_IMAGE and helper["deploy"]["replicas"] == 1,
                "The updater image or replica count is overridden.")
        for key in ("update-control", "update-state"):
            after["volumes"].pop(key)
        service = after["services"]["manager"]
        require(service["environment"].pop("DRIVER_HUB_UPDATE_SOCKET") == "/run/driver-hub-update/control.sock",
                "The updater socket is overridden.")
        mount = next(m for m in service["volumes"] if m["target"] == "/run/driver-hub-update")
        require(mount.get("source") == "update-control" and mount.get("read_only"), "Unexpected socket mount.")
        service["volumes"].remove(mount)
        require(before == after, "The proposed configuration changes other site settings.")

    docker("pull", RELEASE_IMAGE)
    if backup.exists():
        require(backup.read_text() == original, f"Preserve or move the existing backup {backup} first.")
    else:
        with os.fdopen(os.open(backup, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as out:
            out.write(original)

    def replace(content):
        with tempfile.NamedTemporaryFile(dir=base.parent, mode="w", delete=False) as out:
            metadata = base.stat()
            os.fchown(out.fileno(), metadata.st_uid, metadata.st_gid)
            os.fchmod(out.fileno(), metadata.st_mode & 0o777)
            out.write(content)
            out.flush()
            os.fsync(out.fileno())
        os.replace(out.name, base)

    replace(updated)
    try:
        compose("up", "-d", "--wait", "--no-deps", "--pull", "never", "updater", "manager")
        verified()
    except (ValueError, subprocess.SubprocessError, KeyboardInterrupt):
        try:
            compose("rm", "-s", "-f", "updater")
        finally:
            replace(original)
            compose("up", "-d", "--no-deps", "--pull", "never", "manager")
        raise
    print(f"Updater installed and verified. Open About → Check now. Original Compose file: {backup}")


if __name__ == "__main__":
    try:
        install()
    except (OSError, ValueError, KeyError, StopIteration, subprocess.SubprocessError) as error:
        sys.exit(f"Updater setup did not complete: {error}")
