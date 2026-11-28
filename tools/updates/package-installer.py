"""Build the standalone migration asset using the exact published helper image."""
from pathlib import Path
import sys

image, output = sys.argv[1:]
compose = Path("compose.yaml").read_text()
service = "  updater:\n" + compose.split("\n  updater:\n", 1)[1].split("\n  buildkit:\n", 1)[0]
service = service.replace("${DRIVER_HUB_IMAGE:-ghcr.io/magnusoverli/driver-hub:latest}", image)
template = Path("tools/updates/install-updater.py").read_text()
Path(output).write_text(template.replace('"__RELEASE_IMAGE__"', repr(image))
                        .replace('"__UPDATER_SERVICE__"', repr(service)))
