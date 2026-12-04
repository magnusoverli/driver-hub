#!/usr/bin/env bash
# Exercise the release Dockerfile without modifying the checkout or registering a Nomad job.
set -euo pipefail
work=$(mktemp -d)
container=
cleanup() {
  if [[ -n "$container" ]]; then docker rm -f "$container" >/dev/null; fi
  rm -rf "$work"
}
trap cleanup EXIT
context="$work/context"
mkdir "$context"
cp -R Dockerfile .dockerignore package*.json src tools "$context/"
cat >> "$context/Dockerfile" <<'EOF'

FROM scratch AS package-test-output
COPY --from=image-service-package /image-service /
EOF

build() {
  docker buildx build --target package-test-output --output "type=local,dest=$work/$1" "$context"
}

build baseline
# Start the native archive with its packaged command, independent of the manager and Nomad.
case "$(uname -m)" in
  x86_64) native=amd64 ;;
  aarch64|arm64) native=arm64 ;;
  *) echo "Unsupported test architecture" >&2; exit 1 ;;
esac
tag=$(docker load -i "$work/baseline/$native/image-service.tar.gz" | sed -n 's/^Loaded image: //p')
container=$(docker run -d --network none -e DRIVER_HUB_IMAGES_DIR=/tmp/images "$tag")
docker exec "$container" node --input-type=module -e '
  import { setTimeout as delay } from "node:timers/promises";
  for (let attempt = 0; attempt < 20; attempt++) {
    const response = await fetch("http://127.0.0.1:5480/_hub/health").catch(() => null);
    if (response?.status === 200 && await response.text() === "0 images copied") process.exit(0);
    await delay(250);
  }
  throw new Error("Packaged image service did not become ready");
'

echo '// Manager-only change' >> "$context/src/inventory-reader.js"
build manager-change
# Includes the actual archives, tags, and checksums used to construct the Nomad job.
diff -qr "$work/baseline" "$work/manager-change"

echo '// Image service change' >> "$context/src/image-service.js"
build service-change
for arch in amd64 arm64; do
  archive="$arch/image-service.tar.gz"
  test -s "$work/baseline/$archive" && test -s "$work/service-change/$archive" || exit 1
  if cmp -s "$work/baseline/$archive" "$work/service-change/$archive"; then
    echo "$arch: changed image service was not packaged" >&2
    exit 1
  fi
done
