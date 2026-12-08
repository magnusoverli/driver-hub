# Running Driver Hub

Operators use the manager's web app; scripts use the same `/api/v1` endpoints. The customer operates Nomad, and device approval remains in VideoIPath.

## Installation

Use the [Docker Compose installation](README.md#deploy-with-docker-compose) with Compose v2.20+ (or newer) and Linux containers. The `linux/amd64` and `linux/arm64` variants each include the manager, built web frontend, Docker CLI/Buildx, and the image-service package for **both** client architectures. Compose selects the platform for the Docker host; the manager's own architecture does not limit which Nomad clients can run drivers.

Compose publishes the management UI/API on port 8080 on every interface of the host (`DRIVER_HUB_LISTEN_ADDRESS`, default `0.0.0.0`; set `127.0.0.1` to keep it local). Browsers on other machines can use it in one of two ways:

- **Plain HTTP on a trusted network (the default):** open `http://<host>:8080`. `DRIVER_HUB_ALLOW_PLAIN_HTTP` defaults to `true`. The session cookie is then sent without `Secure`, so passwords and sessions cross the network unencrypted. Same-origin and request-header checks still apply.
- **HTTPS (recommended outside development):** put the listener behind an HTTPS reverse proxy that preserves the public `Host` header. Set `DRIVER_HUB_ALLOW_PLAIN_HTTP=false` so the session cookie is `Secure`, and `DRIVER_HUB_LISTEN_ADDRESS=127.0.0.1` if the proxy runs on the same host.

The manager requires authentication even on loopback. Scripts use [Hub API tokens](#api-tokens).

### Registry access

For a private GHCR package, run `docker login ghcr.io --username YOUR_GITHUB_USERNAME` on the deployment host. At the password prompt, use a GitHub personal access token (classic) with `read:packages`; the account must have read access to the package. Public packages can be pulled anonymously. Registry credentials belong in Docker's credential store, not the Hub `.env`. Nomad clients fetch their image-service package from Hub and do not need a GHCR login.

### Installing the manager from a release asset

Download `driver-hub-<tag>-linux-amd64.tar.gz` or `driver-hub-<tag>-linux-arm64.tar.gz` from the GitHub Release to match your Docker host. `docker load` restores the same versioned image tag used by Compose. For example, for `v0.0.1` on AMD64, set `DRIVER_HUB_IMAGE=ghcr.io/magnusoverli/driver-hub:v0.0.1` in `.env` beside the matching `compose.yaml`, then run:

```sh
docker load -i driver-hub-v0.0.1-linux-amd64.tar.gz
docker compose pull buildkit
docker compose up -d --pull never
```

Only the manager is in the archive. For an offline installation, preload the BuildKit image named in your Compose file and use `--pull never` as above. Starting with v0.0.9, Compose normally checks `moby/buildkit:rootless` on each `up`; the attached release file pins the **manager** image, not BuildKit.

### Upgrading a Compose installation

Back up the manager data and keep the Compose project name and data volume. Then run `docker compose pull` and `docker compose up -d`:

- **With the `compose.yaml` from `main`:** it defaults to `ghcr.io/magnusoverli/driver-hub:latest`, which each release moves to itself when GitHub marks it as the repository's latest. Prereleases never move it.
- **With a release's own `compose.yaml`:** it stays pinned to that release, so download the new release's copy first.
- **With `DRIVER_HUB_IMAGE` in `.env`:** that always wins. Set it to the new versioned image (or its `tag@sha256:…` reference).

The commands recreate the manager and sign operators out. Reconciliation rolls out a changed image-service package to Nomad; check the **Environment → Nomad** status strip for image distribution and the expected client count. Keep the previous image reference and backup for rollback. Do not use `down -v` during an upgrade.

The supplied project name remains `driver-hub-trial` for compatibility. For an installation previously built by `docker compose up --build`, add `DRIVER_HUB_IMAGE` to its existing `.env` before using the new Compose file. Keep any site-specific override file. Accounts are stored in the data volume; the new Compose file does not read the old `DRIVER_HUB_INITIAL_PASSWORD` variable. To continue building locally with the bundled Buildx tools, follow the [local image build](README.md#build-the-manager-image-locally).

### Managed updates from About

**New Linux Docker Compose installations:** the supplied `compose.yaml` starts a separate `updater` using the release image's Node.js and Compose plugin. As an administrator, select **About → Enable one-click updates**. This checks the running project, active Compose files, rollback digest and writable image pin, without installing an update. The choice survives restarts in the manager data volume. When the next stable release is ready, review its notes and select **Update** to install it.

The helper has host-administrator access through `/var/run/docker.sock` and read/write access to the installation directory. Only its control socket is shared with the manager. Use a dedicated installation directory with all active Compose files under it. For a manual-only deployment, set `DRIVER_HUB_UPDATER_REPLICAS=0` in `.env` and run `docker compose up -d`. Release notifications still work. For setups without a local Linux Docker socket, use manual updates.

**Existing installations (including v0.0.19):** back up the manager data and site configuration. During a quiet window, run the following as the Compose owner **from the active installation directory** on the Docker host (Linux, Python 3.9+, Docker Compose). Use the installer asset from a release containing the bundled updater:

```sh
curl -fL https://github.com/magnusoverli/driver-hub/releases/latest/download/install-updater.py -o install-updater.py &&
  python3 install-updater.py
```

The command opts the existing installation into managed updates, including older managers that have an **Update** button but no **Enable** button. It discovers the project and ordered files from the running manager, checks for unapplied changes, saves the original base file as `*.pre-updater`, and adds the helper and socket mount. It pulls the **helper** by release digest, and recreates the manager on its **current** image. Custom overrides, `.env`, the project name and data volume stay in place. Open **About → Check now**. Existing systemd installations can keep using their helper.

**If setup is unavailable:** inspect `docker compose ps updater` and `docker compose logs updater`. A helper outage before opt-in does not prevent normal use; once enabled, Hub gates writes if it cannot verify the maintenance state. Preflight refuses unsupported image pins, missing rollback images, or a mismatch with the running Compose files. Apply pending site configuration using the original Compose command before retrying. Keep site settings in `.env` and the active Compose files instead of transient shell exports. Sites requiring private registry credentials in the helper must provision those credentials separately or upgrade manually.

Compose configuration hashes can also differ between plugin versions. For v0.0.21, host Compose 2.38.2 and the helper's 5.8.0 produced different hashes for the same site override. Compare `docker compose version` with `docker compose exec updater docker compose version`. If the installation was started by an incompatible version, use manual updates, or align the host plugin and reconcile the project during a maintenance window before enabling one-click updates.

For a bundled helper, the update journal is in the `update-state` volume (`/var/lib/driver-hub-update/last.json` inside `updater`). After a failed update, read **About** for the outcome. If automatic recovery cannot be verified, restore the previous image and data as appropriate, then archive the journal before restarting the helper. `docker compose down -v` deletes the project volumes.

To return a **migrated** installation to manual updates, wait for any update to finish, remove `DRIVER_HUB_UPDATE_SOCKET` from the manager environment, set `DRIVER_HUB_UPDATER_REPLICAS=0` in `.env`, and run the original `docker compose up -d` command. To re-enable the helper on a **new** installation, remove the zero-replica setting and run `docker compose up -d` again.

#### Alternative: independently managed systemd helper

The manager checks the **Driver Hub** release feed on demand, cached for six hours. **About → Check now** refreshes at most once a minute. Administrators see the *new version's* notes inside the application; **Ignore** hides that version for that administrator only. A development build does not pretend to be a released version. Notifications work without a host updater. Offline installations can continue to use the manual procedure.

**One-time setup (Linux Docker Compose and systemd):** first upgrade manually to a release containing this feature. Back up the data volume, any external site key, `.env` and Compose files. Install Node.js 22+ at `/usr/bin/node` on the Docker host. The updater runs as the existing Docker/Compose owner (Docker access is privileged); it is not part of the web container.

1. From the matching release checkout, install `tools/manage-updates.mjs` and `src/hub-release.js` under `/opt/driver-hub-updater/`, preserving the `tools/` and `src/` directories. Include `package.json` at that root for ES modules. Install `tools/updates/driver-hub-update.service` under `/etc/systemd/system/`.
2. Run `systemctl edit driver-hub-update` and configure the actual deployment, for example:

   ```ini
   [Service]
   User=magnus
   Group=1000
   SupplementaryGroups=docker
   WorkingDirectory=/home/magnus
   Environment=HUB_COMPOSE_PROJECT=driver-hub-trial
   Environment=HUB_COMPOSE_FILES=compose.yaml
   ```

   Use the existing project name, working directory and **every** active Compose file, in order, colon-separated. The socket group must be accessible to the manager container (normally GID 1000). The service account must be able to atomically edit `.env` in that directory. Avoid shell-exported image pins and nonstandard Compose invocation options. Use a normal `.env` file, not a symlink.
3. `systemctl daemon-reload && systemctl enable --now driver-hub-update`. In the **existing** manager service, add `DRIVER_HUB_UPDATE_SOCKET: /run/driver-hub-update/control.sock` under `environment` and `/run/driver-hub-update:/run/driver-hub-update:ro` under `volumes`. Keep all other settings, including site CA mounts. Recreate only the manager using the same Compose project, files and data volume. Do **not** mount the Docker socket in the manager.
4. In **About**, check for updates. Update becomes available for stable official images once the release pipeline publishes the architecture/digest manifest. Existing writes or asynchronous operations must finish first. The manager permits reads but gates writes during the update. A configured but unreachable updater blocks writes until restored or disabled. An installation that needs different services, environment files, a host updater change, or an incompatible data migration should be upgraded manually.

The helper independently checks the official release, pulls by digest, writes the exact pin in `.env`, and recreates only `manager` and `host-route`. It does not replace the Compose file, upgrade BuildKit, or call Nomad lifecycle endpoints. Normal manager startup can reconcile `driverhub-images`. Sessions may require sign-in again. **About** retains the last outcome even if the initiating browser is closed.

The previous official image remains local. Failure during replacement or verification triggers rollback to its **exact digest**, not `latest`. If the helper restarts midway through a replacement, it conservatively restores the previous build. It verifies the backend version and frontend before declaring success. If rollback itself cannot be verified, the helper blocks another update: inspect the Compose services and `/var/lib/driver-hub-update/last.json`, perform the manual recovery above, then stop the helper, archive that journal, and restart it. Rollback restores binaries, not data; keep normal backups. For a release that cannot be rolled back safely on the same data, maintainers must bump `formatEpoch` in `src/hub-release.js` before publishing.

### Publishing a manager release

Publish a **GitHub Release** from a commit containing [the image workflow](.github/workflows/release-image.yml), using a tag such as `v1.2.3` or `v1.2.3-rc.1` (`alpha.N` and `beta.N` are also accepted). A branch push, a bare Git tag, or saving a draft does not publish an image. A published prerelease gets its own exact tag.

The workflow tests the backend and starts the runtime image with the installation Compose file. It verifies the UI, embedded package checksum and an OCI export with the bundled builder after administrator opt-in. Pull requests run verification without publishing. On a published release, a separate job uses GitHub's workflow token with `packages: write` to push the multi-platform image to `ghcr.io/<owner>/driver-hub:<release-tag>`. The job summary gives the digest-pinned reference for `.env`. No `latest` tag is published. Use a new version for changed content and check that the first package's visibility and read access match the intended deployment audience.

After the push, CI pulls each platform from that digest and attaches its Docker image archive to the same GitHub Release. Only the attachment job needs `contents: write`.

### Manager settings

The environment holds only what the manager needs before its web interface runs, or what describes the machine it runs on. Everything else is saved in the site settings and changed under **Environment** and **Administration** in the web interface (or with the endpoints in [site setup](#site-setup-after-container-startup)). **Administration → Settings → Startup settings** lists the values below as the running manager sees them; changing one takes a restart.

| Setting | Where | Purpose |
| --- | --- | --- |
| `HOST`, `PORT` | Manager | Bind address and port of the API and web interface. Defaults to `127.0.0.1:8080` natively; the container binds `0.0.0.0`. |
| `DRIVER_HUB_DATA_DIR` | Manager | Durable archive and release metadata, verified images (`images/`), accounts and site settings; default `~/.driver-hub`. |
| `DRIVER_HUB_DISTRIBUTION_PORT` | Manager | Port of the read-only listener the Nomad clients fetch images from (see [image distribution](#image-distribution)); default `5481`, on every interface. |
| `DRIVER_HUB_DISTRIBUTION_ADDRESS` | Manager | Overrides **Hub download address** in Environment → Nomad → Configuration. Use the host, optionally with a port, at which Nomad clients reach the distribution listener. |
| `DRIVER_HUB_WEB_DIR` | Manager | Built frontend to serve; default `web/build` beside `src/`. Without an `index.html` there, the manager serves only the API. |
| `DRIVER_HUB_SITE_KEY_FILE` | Manager | Key for the saved site settings; see the end of [site setup](#site-setup-after-container-startup). |
| `DRIVER_HUB_BOOTSTRAP_USERNAME`, `DRIVER_HUB_BOOTSTRAP_PASSWORD_FILE` | Manager | The first administrator; see [operator sign-in](#operator-sign-in). |
| `DRIVER_HUB_ALLOW_PLAIN_HTTP` | Manager | Default `true`: browsers on other machines can sign in over plain `http://`, and the session cookie is sent without `Secure`. For trusted networks only. Set `false` behind HTTPS, so the cookie is `Secure` (it then works over HTTP only at `localhost`). In Compose, set it in `.env`. |
| `DRIVER_HUB_ADMIN_TOKEN` | Manager | Optional emergency administrator bearer token, for when every administrator account is locked out. Prefer API tokens for scripts. |

Saved in the site settings instead:

| Setting | In the web interface | Purpose |
| --- | --- | --- |
| Nomad address, namespace, datacenters, ACL token | Environment > Nomad > Configuration | Nomad HTTP(S) API, namespace (`default`) and datacenters (`dc1`). Use a stable HTTPS endpoint and a dedicated namespace in production. The ACL must cover driver service jobs, the image system job, allocation checks and the Variables below. |
| Nomad web interface | Environment > Nomad > Configuration, Nomad jobs | Allocation log links use the cluster address and the operator’s own Nomad login. Override the address only if browsers reach Nomad at a different HTTP or HTTPS origin. |
| Shared writers | Environment > Nomad > Configuration, Nomad jobs | On if another process can edit Hub jobs directly. Disables job purge, which has no server-side revision check, so devices cannot be deleted. |
| Source builds | Administration > Settings | Lets administrators build reviewed source from the public repository using Docker Buildx. Off by default; it can only be turned on when the manager can build (see [customer builds](#customer-builds)). |
| Request timings | Administration > Settings | Returns `Server-Timing` with API duration and upstream call, decoded response byte and error counts. Shared reads are counted on the request doing the work. |
| VideoIPath | Environment > VideoIPath > Configuration | See [site setup](#site-setup-after-container-startup). |
| API tokens | Administration > API tokens | See [API tokens](#api-tokens). |

### Image distribution

Saving the Nomad connection starts image distribution. The manager writes the desired image list to `nomad/jobs/driverhub-images`, then registers the `driverhub-images` system job in that namespace and its configured datacenters. No customer registry is needed. Use the Hub container for this workflow: a source checkout without the packaged image service reports `unavailable` with `reason: "no_package"`.

On startup Hub reconciles the image-service job. From v0.2.15 onward, manager-only changes leave its packages unchanged. Updates to the registry code, its pinned Node/Alpine runtime (`IMAGE_SERVICE_NODE` in `Dockerfile`), or the Nomad job configuration can still roll it. A rollout can briefly delay image pulls on the affected client; running drivers do not use the registry for device or VideoIPath communication.

**Automatic download address:** Hub remembers the hostname used to save the connection (UI or API), drops the web port, and uses the distribution port. When setup is through `localhost`, the supplied Compose file includes a `host-route` helper: on Linux it asks the host kernel which source IP it would use to reach the Nomad VIP, outside the manager's bridge network. The helper listens only on a shared Unix socket and receives only the destination IP. On Docker Desktop the Linux VM's IP is not the physical host IP; on Windows the helper uses the Compose machine name when available. Clients must be able to resolve the selected name and reach the distribution port.

If automatic selection is unavailable, open Hub using its LAN name or IP and save the connection again. For a split network, reverse proxy or remapped port, set **Hub download address** to a client-reachable `host[:port]`. Existing overrides are preserved; `DRIVER_HUB_DISTRIBUTION_ADDRESS` takes precedence. With no usable address Hub reports `distribution_address_required` before writing either the job or the Variable. When upgrading, use the updated Compose file for the localhost lookup helper.

- **Pulls stay on the machine.** Driver jobs pull from `127.0.0.1:5480`, the copy on their own client. Docker accepts plain HTTP from a registry in `127.0.0.0/8` without configuration. Docker documents this, but advises against relying on it; a daemon configured otherwise needs `127.0.0.1:5480` in its `insecure-registries`.
- **Every client keeps a copy.** The service copies the published images on Hub's list from the manager or a peer. If Docker asks for a pinned root manifest before a newly staged image appears on the local list, the service can fetch it on demand and keeps the fresh copy through a one-hour grace period. With the manager down, a replacement driver needs a running local image service and either a local copy or a reachable peer with the complete image.
- **Content is verified.** Hub lists each image's root digest in the job's Nomad Variable, `nomad/jobs/driverhub-images`; copies check every file against its SHA-256, and driver jobs pin the digest, so a source cannot substitute an image.
- **Package upgrades.** The service itself ships as a gzipped `docker save` archive in the Hub container. On installation or upgrade, Nomad fetches `/_hub/image-service-<sha256>.tar.gz` from the manager's distribution port, verifies the job's checksum, and Docker loads that exact filename. A shorter replacement never overwrites an older archive in the retained task directory. Once running, the service removes old package archives and keeps the current one for restart. A client that has never obtained the package needs the manager to bootstrap.

**Reading image status:** Open **Environment → Nomad**, or request `GET /api/v1/integrations/images` as a viewer or administrator. `running` is the number of running current allocations. `upToDate` counts those with a passing `images-copied` check for the list rendered on that client. These counts do not measure driver or device health.

| State | Meaning or next check |
| --- | --- |
| `not_configured` | Save a Nomad connection first. |
| `unavailable` | The manager has no image-service package. Use the packaged Hub container. |
| `starting` | Hub has not finished its first reconciliation, or clients are still starting. Two healthy copies and one pending download can correctly show `running: 2`, `upToDate: 2`, `state: "starting"`. |
| `copying` | Some services are running, but checks or other current allocations are not healthy yet. Look at `problems` and the `images-copied` checks. |
| `ready` | At least one current allocation is running and all current allocations wanted by Nomad pass their copy check. Compare `running` with your expected client count. |
| `failing` | Hub could not reconcile the job or its Variable, or no copy is running and an allocation reported a problem. Check the returned `reason`/`detail` or the task events on the named client. Superseded allocation failures are excluded. |

What it needs from the cluster:

- Port `5480` free on every client. Nomad reserves it for the job, and the service listens on every interface so other clients can copy from it.
- The Docker driver's defaults: host networking and loading an image from a file.
- Disk for the images in use, in the allocation's data directory; it is kept when Nomad replaces the allocation on the same client.
- Clients must reach the manager's distribution listener (default TCP `5481`) for package and image downloads, and each other's TCP `5480` for peer copies. Both are read-only HTTP listeners: restrict them to the client network. For `Failed Artifact Download`, compare the job's artifact URL and checksum with what the client can fetch at the advertised address. Do not disable checksum verification.
- Clients are `linux/amd64` or `linux/arm64`. The job has one task group per architecture, each running the image service built for it, and all copies serve one another. Drivers are placed only on architectures that both their image and the image service support.

Back up retained releases, `DRIVER_HUB_DATA_DIR/images`, `DRIVER_HUB_DATA_DIR/labels` (operator-entered device names) and `DRIVER_HUB_DATA_DIR/events` (the audit trail of device changes); use the customer's normal Nomad backup process for jobs and Variables. Do not delete a published digest needed by a running deployment or its rollback version.

**Upgrading from the separate image host:** Remove `imageHost` from scripts that call `PUT /site/deployment`; that field is no longer accepted. Upgrading the manager does not rewrite existing driver jobs. Before retiring the old host, inspect the pinned `image` in `GET /api/v1/deployments/{nodeId}` for each device. For jobs still pointing there, preview a start or version update as appropriate and apply it during the device's maintenance window. Confirm the job now pins `127.0.0.1:5480/driverhub/…@sha256:…` and verify the driver check.

## Operator sign-in

**First administrator:** on a fresh installation, sign in locally as `admin` with `LicenseToDeploy!`. A session using this default can only check its identity, change the password or sign out. Choose a different password with at least 10 characters, including an uppercase letter and a digit, to continue. This browser stays signed in with a fresh session; all previous sessions for the account become invalid. Restarting or upgrading with the existing data volume never resets the password.

For unattended provisioning, set `DRIVER_HUB_BOOTSTRAP_PASSWORD_FILE` to a protected UTF-8 file containing a private initial password (one trailing line ending is ignored). In Docker, mount the file read-only, readable by UID 1000. A distinct private password bypasses the default-password prompt. Set `DRIVER_HUB_BOOTSTRAP_USERNAME` to choose another username. Alternatively, setting only `DRIVER_HUB_ADMIN_TOKEN` preserves token-only bootstrap: create the first admin via `POST /api/v1/users` with the bearer token.

### API tokens

Administrators create bearer tokens for scripts under Administration > API tokens, each with a name and the `admin` or `viewer` role. A request with `Authorization: Bearer <token>` then gets that role without signing in. The token is shown once, when it is created; Hub keeps only its SHA-256 hash in `DRIVER_HUB_DATA_DIR/auth/api-tokens.json`. Deleting a token stops it working at once.

| API | Behavior |
| --- | --- |
| `GET /api-tokens` | Admin only. Lists tokens: `id`, `name`, `role`, `createdAt`, `createdBy`. Never the token. |
| `POST /api-tokens` | Admin only. `{ "name": "...", "role": "viewer" }`. Returns the record with `token`. Names are unique ignoring case (`409 token_name_taken`). |
| `DELETE /api-tokens/{id}` | Admin only. Revokes the token. |

**Frontend:** all paths below are relative to `/api/v1`. On page load, call `GET /auth/session`; a 401 means show the login form. Send `Content-Type: application/json` with JSON bodies and **`X-Driver-Hub-Request: 1` on login, logout, and every non-GET cookie-authenticated request**, including deploy-form previews. Use same-origin fetch so the browser handles the `HttpOnly; Secure; SameSite=Strict` cookie. Do not enable cross-origin credentialed access at a proxy. A bearer header selects service authentication on management routes; omit it when acting as a signed-in user.

| API | Behavior |
| --- | --- |
| `POST /auth/login` | `{ "username": "...", "password": "..." }`. Sets an 8-hour session cookie and returns `{username, role, provider}`. If login or `GET /auth/session` also returns `mustChangePassword: true`, use `POST /auth/password` before accessing management routes (`403 password_change_required`). Bad credentials and disabled accounts return the same 401. Repeated failures or too many concurrent verifications return 429. |
| `GET /auth/session` | Returns the current operator; use `role` (`admin` or `viewer`) to choose which controls to display. The API also enforces permissions. |
| `POST /auth/logout` | Revokes the current session and clears the cookie. Restarting the manager signs everyone out. |
| `POST /auth/password` | On first login, send `newPassword`; the response returns the operator and a fresh session cookie. Otherwise send both `currentPassword` and `newPassword`, then sign in again. In both cases all previous sessions become invalid. |
| `GET /users`, `POST /users` | Admin only. List local accounts or create one with `username`, `password`, and `role`. Usernames are case-insensitive; new passwords require at least 10 characters, including an uppercase letter and a digit (up to 1024 UTF-8 bytes). |
| `PATCH /users/{username}` | Admin only. Supply `role`, `enabled`, and/or a replacement `password`. Changes invalidate the user's sessions. The last enabled local admin cannot be disabled or demoted. |
| `DELETE /users/{username}` | Admin only. Deletes a local account and ends its sessions. Refuses the last enabled admin (`409 last_admin`) and the signed-in operator's own account (`409 own_account`). Recreating the username starts a new account; sessions of the deleted one never become valid again. |

**Persistence and recovery:** back up `DRIVER_HUB_DATA_DIR/auth` with the manager data and restrict access to it. The account store contains salted scrypt hashes and roles. Use one manager per directory. A second admin (or an operator with host access who configures the admin service token and restarts the manager) can reset a forgotten password. Operator sessions are held in memory; signing out does not affect any running driver.

**Future LDAP:** sessions use an identity provider with `authenticate(username, password)` and `resolve(username)`. The provider returns a username, provider identifier, Hub role and authorization revision. Disabled users or changed roles/revisions lose access on the next request. An LDAP provider can map directory groups to Hub roles behind this interface; the browser contract stays the same. Only the local provider is implemented today.

## Site setup after container startup

The supplied Compose file mounts the named data volume at `/data`. After first login, the **Dashboard**'s **Environment** panel shows the Nomad cluster, VideoIPath target and image distribution, and links to each page; configure them under **Environment → Nomad** and **Environment → VideoIPath**, on each page's **Configuration** tab.

The site endpoints below are admin-only; integration status is also readable by viewers. Paths are relative to `/api/v1`. Supply the latest site `revision` on each PUT; it covers all site settings. Tokens are write-only.

| Request | Input and result |
| --- | --- |
| `GET /site` | Returns revision, addresses, namespace, datacenters, `nomad.plainHttp`, token availability and per-device assignments (UUID and SHA-256 token fingerprint). No credential values. |
| `PUT /site/nomad` | `{"revision":0,"address":"nomad.site.example","token":"<Nomad ACL token>"}`. Initial setup defaults to HTTPS on port 4646. After setup, send the revision and only the fields to change. To edit the current cluster's address, include `"sameCluster":true`; without it an address change selects a different cluster. Omit the token to retain it for the same cluster, or send `null` to clear it. `distributionAddress` takes a client-facing `host[:port]`, or `null` for automatic selection. Hub checks the leader and job-list access before saving unless `"saveOnly":true`. |
| `PUT /site/deployment` | `{"revision":1,"nomadUiOrigin":"https://nomad.site.example","sharedWriters":false}`. Each field is optional: an omitted one keeps its value; setting `nomadUiOrigin` to `null` restores the cluster address for web links. |
| `GET /integrations/images` | [Image distribution state and counts](#image-distribution), number of published `images`, manager `source` address and `problems` per client. |
| `GET /integrations/nomad/clients` | The cluster's clients for **Environment → Nomad → Clients**, readable by viewers: `name`, `datacenter`, `status` (`ready`, `initializing`, `down`, `disconnected`), scheduling `eligible` and `draining`, Nomad `version`, whether it is `inDatacenters` Hub places drivers in, how many Hub `devices` run there and the `imageService` allocation's status. Needs node read access (see the ACL policy below); without it the answer is `{"clients":[],"reason":"access_denied"}`. |
| `PUT /site/manager` | `{"revision":2,"buildsEnabled":true,"timings":false}`. Turning builds on returns `409 builds_unavailable` when the manager cannot build. `GET /site` reports that as `manager.buildsAvailable`. |
| `GET /site/environment` | The startup settings from the table in [installation](#installation): each `name`, `value` in effect, and `source` (`environment`, `default` or `unset`). Secrets report only their source. |
| `PUT /site/videoipath` | `{"revision":1,"address":"vip.site.example","tokens":["<driver token A>","<driver token B>"]}`. A bare host uses `wss://vip.site.example/x-driver/v1`. Specify a non-default TLS port in the address. Explicit `ws://` remains available for compatible lab drivers. Existing saved targets and staged jobs retain their schemes. The default `tokenMode` is `per-device`. Repeat with the current revision to add more pre-issued tokens. Saving does not open a driver session. |
| `DELETE /site/videoipath/tokens/{fingerprint}?revision=N` | Removes a per-device token from the pool, identified by the SHA-256 fingerprint that `GET /site` lists under `videoipath.pool`. Allowed for an unused token, or one reserved for a device whose deployment no longer exists; a token of an existing deployment returns `409 token_in_use`. Revoke removed tokens in VideoIPath. |
| `GET /integrations/videoipath` | Shared by the Environment page, viewers, and site readiness. Reports the saved driver route and the status reader independently, even with no staged drivers. **Check again** requests a fresh read as an administrator. Inventory membership, Inspect reachability and the driver's own device contact are independent. A partial reader result names the unavailable sources; “last read by Hub” is a successful source query, not a device heartbeat. |
| `POST /site/videoipath/check` | Administrator check of the saved `/x-driver/v1` route. Hub uses HTTP for WS and certificate-verified HTTPS for WSS, without credentials, redirects, or a WebSocket upgrade. HTTP 401/403 or 426 shows a responding, protected or upgrade-required endpoint; other HTTP replies are reported separately from network or TLS errors. A failed check leaves settings saved. This does not validate a token or a driver session. |

**Trusted development networks:** Hub defaults to HTTPS for credentials sent to a remote Nomad API. If a development cluster serves only HTTP, enter an explicit address such as `http://nomad.dev.example:4646` and select **Send the token over plain HTTP** when keeping or supplying an ACL token. In `PUT /site/nomad`, send `"plainHttp": true`; the saved flag defaults to `false`. Without permission Hub returns `422 nomad_plain_http` before sending the credential. The exception also permits site-managed driver registration over that unencrypted connection. Use HTTPS in production. This setting affects the manager's connection to Nomad, not browser sessions, driver connections to VideoIPath, or the image listener ports.

**Token ownership:** Create external-driver bearer tokens in the VideoIPath CLI. Hub reserves one distinct token per device UUID when actually staging. A preview consumes none. An empty pool returns `409 driver_token_pool_empty`; it never falls back to sharing. Retrying a failed stage with the same UUID reuses its reservation. Rescheduling, restarting, updating and rolling back an existing device do not claim another token. To deliberately share one token among future deployments, set `"tokenMode":"shared"` and supply `"token"` instead of `"tokens"`. Revocation remains in VideoIPath. Match the admin-visible fingerprint to your issuance record; the logged fingerprint should be computed on the exact token bytes without a newline.

**Stage:** Send a client-generated lowercase UUID in `Idempotency-Key` for new site-managed devices (the existing `nodeId` for migration). Omit VideoIPath connection settings. The driver receives `VIDEOIPATH_URL`, `VIDEOIPATH_TOKEN` and `VIDEOIPATH_NODE_ID`; the driver must support those bindings and establish the WebSocket itself. For different env/file bindings, a release can declare `"videoIPathInputs":{"url":"backendUrl","token":"backendToken"}` referencing a public string and a secret string input. Set `"inheritSite":false` at staging to use manual release settings. Switching to a different cluster leaves existing jobs on their original target and clears the site's VideoIPath defaults for future jobs.

**Advertised device name:** When adding a device, Hub uses **Device name** for a release's declared non-secret string input bound to `DRIVER_DEVICE_LABEL`. The value is saved with the driver configuration. Existing devices can change that input under **Configuration → Edit** and apply the change to the driver. Renaming the Hub record alone does not restart it. API clients can explicitly set the driver input to override the initial Hub name.

**Storage and access:** Give the manager read/write access to the task Variables at `nomad/jobs/driverhub-<uuid>/device/driver` in its namespace, in addition to its existing job rights. To let it remove that Variable when a deployment is deleted, also grant `destroy` on the same path; without it the deletion succeeds and reports the Variable as left behind. The job contains a reference; the allocation reads its token from Nomad independently of the manager. Use HTTPS to remote Nomad when delivering credentials.

### Moving a Nomad cluster

For new installations, point a stable DNS name at the cluster VIP and configure Hub with that name. Prefer HTTPS and a certificate valid for the name. When the VIP changes, update the DNS record and allow for its TTL; new connections use the new IP with the same origin, token and device bindings. No address approval or Hub restart is needed.

In **Environment → Nomad → Configuration**, edit **Address** and choose **Save**. A bare host or IP retains the current scheme and port. Leave **Switch to a different cluster** unchecked. Hub retains its ACL token, VideoIPath integration and device bindings, including devices in other namespaces. **Save** persists your edits even if the cluster cannot be reached. **Check and save** leaves the previous settings in place if the check fails.

For HTTPS on the same port, Hub authenticates the original TLS server identity at the new address and uses the original HTTP Host header. The old IP need not be reachable. If the certificate no longer covers that identity, the API port changes, or the cluster uses plain HTTP, verify the new API origin against the cluster's network configuration. Then approve that exact move from the Hub host's Compose directory:

```sh
docker compose exec -T manager node /app/tools/nomad-origin.mjs approve \
  'http://192.0.2.10:4646' 'http://192.0.2.20:4646'
```

The Configuration tab shows the command for the proposed move. Run it before cutover or after saving; the next connection check picks it up. Approvals survive manager replacement in the site data volume. For subsequent moves, the first argument remains the **original** cluster origin. Use `revoke` with the same arguments to remove the local approval. The plain-HTTP token opt-in still applies.

For declarative provisioning (or managers on v0.2.16), `DRIVER_HUB_NOMAD_CLUSTER_ORIGINS` also accepts a comma-separated list of exact origins belonging to one cluster, including its original origin. Changes to that environment variable require recreating the manager. Removing a local approval does not override this host setting or normal TLS verification.

### Private VideoIPath CA

Provision a PEM file containing only that site's public CA certificates. With v0.0.25 or later you can install it in the existing manager data volume, without editing Compose or restarting Hub. Use the exact canonical WSS URL displayed in **Environment → VideoIPath**, including any non-default port. The filename is the SHA-256 of that URL with no trailing newline. From the Compose installation directory:

```sh
endpoint='wss://10.69.24.24/x-driver/v1'
key=$(printf '%s' "$endpoint" | sha256sum | cut -d' ' -f1)
docker compose exec -T manager sh -ec '
  dir="$DRIVER_HUB_DATA_DIR/site/videoipath-trust"
  mkdir -p "$dir"
  tmp=$(mktemp "$dir/.ca-XXXXXX")
  trap '\''rm -f "$tmp"'\'' EXIT
  cat > "$tmp"
  mv "$tmp" "$dir/$1.pem"
' sh "$key" < /etc/driverhub/videoipath-lab-ca.crt
```

Select **Check again** in **Environment → VideoIPath**. New site-managed devices inherit the designated CA; reapply the same driver version to refresh an existing device. A publicly trusted endpoint needs no file. Back up the trust directory with the rest of the manager data.

Alternatively, mount the site's public CA read-only in the **manager**. If the manager already mounts the site's dedicated CA for `NODE_EXTRA_CA_CERTS`, reuse that same file. Set these manager environment variables (in `.env` with the supplied Compose file), then recreate the manager. This explicit configuration takes precedence over the data-volume lookup:

```dotenv
DRIVER_HUB_VIDEOIPATH_CA_ENDPOINT=wss://10.69.24.24/x-driver/v1
DRIVER_HUB_VIDEOIPATH_CA_FILE=/etc/driverhub/trust/videoipath-lab-ca.crt
```

The URL must match the secure driver endpoint in **Environment → VideoIPath**. Designate only a site-specific file, never a system or multi-site trust store. DriverHub verifies the endpoint against this bundle and checks its hostname/IP. When adding a device, use the site connection. A release declaring a non-secret string path bound to `VIDEOIPATH_CA_BUNDLE` (including `rust-example:0.4.0`) receives the CA automatically; an incompatible release cannot be staged with this trust. Manual connections and other sites do not inherit the file.

Nomad stores a snapshot of the public PEM with the job and renders a read-only file on whichever client runs the allocation. Replacing the manager's PEM does **not** change a running or rescheduled allocation. Make the new file visible inside the manager (recreate it if a single-file bind mount still points to the old inode), check the endpoint, then explicitly **update the deployment**, even at the same version. Rollback restores the previous revision's trust. The token stays in its Nomad Variable throughout.

Example [Nomad ACL policy](https://developer.hashicorp.com/nomad/docs/other-specifications/acl-policy) (replace the namespace with the actual site namespace):

```hcl
namespace "driver-hub" {
  capabilities = ["list-jobs", "read-job", "submit-job"]
  variables {
    path "nomad/jobs/driverhub-*/device/driver" {
      capabilities = ["read", "write", "destroy"]
    }
    # The list of images for the image service on the clients.
    path "nomad/jobs/driverhub-images" {
      capabilities = ["read", "write"]
    }
  }
}
```

To list the cluster's clients under **Environment → Nomad → Clients**, add a top-level `node { policy = "read" }` block; without it that tab says the token cannot read them and everything else works. The `driverhub-*/device/driver` path is only needed for site-managed registration. For in-Hub driver logs, add `read-logs` to the namespace capabilities; exec, filesystem browsing and node administration are unnecessary. To provision a device secret through Hub, also grant Variable `read` and `write` on `nomad/jobs/driverhub-<nodeId>` for those devices (no `destroy`). Use a dedicated namespace and HTTPS. Without these optional permissions inventory and the rest of the lifecycle remain available. Use an HTTPS gateway with client authentication if the site requires mTLS; Hub does not load per-target client certificates.

One manager process owns a data directory. Settings, including reservations, are persisted under `DRIVER_HUB_DATA_DIR/site` with AES-256-GCM. By default the key is created alongside the ciphertext: anyone with access to both can decrypt it. To separate the key, mount a file containing exactly 32 random bytes and set `DRIVER_HUB_SITE_KEY_FILE` **before first setup**. Protect and back up the state and corresponding key; losing assignments can lead to token reuse.

## Deploy and migrate

The following paths are relative to `/api/v1`. JSON requests use `Content-Type: application/json`. A `2xx` submission means Nomad accepted desired state; it does not mean that the allocation is healthy. After a timeout, **read deployment state before retrying**.

| Operation | Request | Result |
| --- | --- | --- |
| Acquire | `PUT /retained/{driverId}/{version}` | Downloads immutable release metadata, settings declaration and archive. `GET /retained` lists local releases, including customer builds. |
| Remove a release | `DELETE /retained/{driverId}/{version}` | Admin only. Checks current and rollback references. `409 release_in_use` lists `details.deployments` with `use: current`, `previous`, or `unconfirmed` (unfinished write or another target). Without Nomad, only an unpublished release with no journal references can be removed. |
| Stage | `POST /deployments` with `driverId`, `version`, `settings`, and optional `nodeId` | Validates configuration, verifies and publishes the image, then creates a persistent zero-instance job. Returns `nodeId`, digest-pinned `image`, `revision`, `evaluationId`. |
| Save without staging | `POST /deployments` with `saveOnly: true` | Save validated settings, identity, image and target binding locally. No job is created and the cluster need not be reachable. |
| List / inspect | `GET /deployments` or `GET /deployments/{nodeId}` | Hub lists saved devices with their namespace, requested state and separate `runtimeState`: `present`, `missing`, `unknown`, `conflict`, `access_denied`, or `other_target`. Detail includes saved settings, image, prior version, target binding and available allocation evidence. `revision` is the last confirmed Nomad job index (zero before staging); `deviceRevision` is the independent Hub revision. |
| Create stopped job | `POST /deployments/{nodeId}/recreate` with `deviceRevision` | Requires a confirmed absent job on the bound target. Preserves identity and verifies image digest. Accepts `?dryRun=true`. After restoring a previously deployed job, confirm the original driver is stopped before starting. |
| Supply a device secret | `PUT /deployments/{nodeId}/secret` with `deviceRevision`, `key`, `value` | Admin only, for a declared reference on a stopped device. Writes only the selected key with a Variable compare-and-set; the response and audit trail exclude the value. |
| Read driver logs | `GET /deployments/{nodeId}/logs?allocationId=UUID&stream=stderr` | Admin only, for an allocation of this owned job. `stdout` and `stderr` return up to 32 KiB; no arbitrary task, file or follow mode. |
| Name a device | `PUT /deployments/{nodeId}/label` with `{"label":"Studio 3 meter"}` or `{"label":null}` | Admin only. 1–80 characters, trimmed, no control characters. Nomad shows `Studio 3 meter (driver-id)` or, without a label, `driver-id (short-node-id)`. Renaming updates Hub immediately without restarting the job. Nomad picks up the label on the next start, update, or rollback that registers a new job version. |
| Find updates | `GET /updates` | Compares each deployment with discovered stable versions of the same driver. Shows newer versions by SemVer precedence; customer builds are never automatically treated as outdated. Suggestions do not download or deploy anything. |
| Start / cut over | `POST /deployments/{nodeId}/start` with `revision` | Sets desired count to one. For migration, first stop the original process, then include `originalStopped: true`. |
| Update | `POST /deployments/{nodeId}/update` with `revision`, `version`, optional replacement `settings` and `strategy` | Running version changes default to `prewarm`. Hub prepares the exact image on another eligible client, confirms the old task exited, starts the replacement there, then releases the placement pin. `direct` explicitly selects the ordinary Nomad update (e.g. single-client sites). Stopped devices stay stopped. Both strategies preserve identity and save the previous version **and settings**. |
| Roll back | `POST /deployments/{nodeId}/rollback` with `revision` | Switches to the preceding saved version/settings. Does not undo physical device configuration changes. |
| Restart | `POST /deployments/{nodeId}/restart` with `revision` | Replaces the running allocation with a new one of the same version and settings, by changing a job meta value. Refused with `409 deployment_stopped` for a stopped device. Claims no new VideoIPath token. |
| Stop | `POST /deployments/{nodeId}/stop` with `revision` | Sets count to zero without needing the image store. Keeps deployment state. For migration back to an external host, verify that the allocation has actually stopped before restarting the original. |
| Delete | `DELETE /deployments/{nodeId}?revision=N` | Admin only, for a stopped deployment with no nonterminal or `lost` allocations. Purges the job/history and label. Cleanup removes only the registration key whose write Hub recorded, with a Variable CAS check; other keys and the device's own secrets path are preserved. The reserved VideoIPath token stays in its pool. Cannot be undone. |
| Audit changes | `GET /events?nodeId=…&limit=…` | Lifecycle changes made through Hub, newest first: stage, start, stop, restart, update, rollback, rename and delete, with the actor (operator, API token name, emergency token) and outcome (`succeeded`, `failed` with its error `code`, or `uncertain`). An accepted stage, start, stop, restart, update, rollback or recreation also has the job `revision` it created and a `result`: `pending` until Hub sees that job revision run (or, for a stop, nothing older still runs) and records `applied` with the client in `detail`; `failed` with the failing task event, or `timeout` when it was not running 30 minutes later; or `superseded` when a newer change replaced it first. Hub checks open changes against Nomad when events are read, at most 20 at a time, and saves final results. Kept in `DRIVER_HUB_DATA_DIR/events` (newest 1000). Never contains settings. Changes made directly in Nomad are not recorded. |

Example stage body using the proposed meter configuration:

```json
{
  "driverId": "exampleco-meter",
  "version": "1.4.0",
  "settings": {
    "deviceHost": "meter-01.site.example",
    "deviceCredential": {"secretRef": "device_token"}
  }
}
```

For a new device omit `nodeId`; Hub generates one. For an existing device supply its lowercase UUID. Hub uses one service job with the stable ID `driverhub-<nodeId>` and passes `VIDEOIPATH_NODE_ID` to the container. Its display name is separate from its ID. Nomad requests one running allocation per started device across the eligible clients, not one per client. For a driver that reads another env or file binding, set `"nodeIdInput":"nameOfInput"` at the top of the configuration declaration. Hub fills that non-secret string input with the same UUID and rejects conflicting operator values. Approve newly discovered devices in VideoIPath.

**Settings delivery:** env bindings use a rendered Nomad env file; file bindings render allocation-scoped files and mount them read-only at the declared container paths. For each secret, set its key from the stopped device's Configuration or provision it directly in `nomad/jobs/driverhub-<nodeId>`. Use identifier-style keys such as `device_token`, starting with a letter or underscore. Hub forwards submitted values to Nomad; only references enter Hub's device record. Workload identities read Variables independently of Hub.

Runtime lifecycle changes check the reviewed job revision and accept the reviewed `deviceRevision` as a second precondition. Hub serializes lifecycle, release deletion and site writes within one manager. Nomad **does not** offer a conditional purge: grant exclusive job-write access to Hub or disable purge. External job edits are reported as conflicts. Missing, conflicting and unreachable runtimes do not replace Hub's saved configuration. Operators can still inspect and rename the device.

Back up `site/deployments/`, `site.enc` and its key, releases, images and events together with Hub stopped for a consistent snapshot. Device files are private to the manager and contain configuration and secret references; back up the actual Variables via Nomad. Restore the same installation identity and target binding. Do not run the old manager against upgraded device files: restore the pre-upgrade snapshot for a downgrade. At startup Hub upgrades earlier release-pin records when their owned job is readable; it cannot reconstruct missing settings from a pin alone. Switching targets preserves records, references and reservations; select the original target to manage its jobs. For `nomad_write_unconfirmed`, inspect the device before retrying; replay an initial stage with its original idempotency key. Borrowed or changed registration Variables are not removed. For `registrationVariable: failed`, resolve the old registration key and retry DELETE at the same revision. Pending deletion prevents ID reuse.

## Client API contract

### Render and validate the deployment form

`POST /api/v1/retained/{driverId}/{version}/deploy-form` returns the form for a locally retained release. Use the identical `/api/v1/releases/{driverId}/{version}/deploy-form` route to inspect a published release before retaining it. Both accept viewers. Send JSON `{}` for the initial form; resend with the current `settings` object to validate edits. For example:

```json
{"inheritSite":true,"settings":{"deviceHost":"meter.local","deviceCredential":{"secretRef":"device_key"}}}
```

`inheritsSite` reports the effective choice. Omitting `inheritSite` follows staging's default (inherit if configured); `true` requires a configured site (otherwise 409); `false` uses manual release settings. Optional `nodeId` is the existing or planned deployment UUID for checking identity-bound fields; normally omit identity fields from `settings`.

| `fields[].source` | Frontend behavior |
| --- | --- |
| `operator` | Render the declared type, required flag, optional `description`, default and limits (`minimum`, `maximum`, `minLength`, `maxLength`). For `secret:true`, collect a **reference name** matching `secretRefPattern` and submit `{"secretRef":"name"}`; a secret's length limits describe its value, which Hub never sees, and are not applied to the name. A required field with a default may be omitted. |
| `site` | Show as supplied by the site. Omit from `settings`, including URL and token bindings with custom names. |
| `identity` | Show as supplied by Hub, including for migrations that use a top-level `nodeId`. Omit from `settings`. |

HTTP 200 returns `validation: {"valid":boolean,"errors":[{"field":"…","code":"…"}]}` even for an incomplete form. Join error `field` to field `name`. The response contains declaration metadata, not entered values or resolved secrets. The calculation checks deployment inputs only; it neither checks token availability nor plans placement. Follow it with the deployment dry run when ready. The older `/validate` endpoints still check the raw release declaration without site or identity inheritance.

### Client discovery and lifecycle requests

`GET /api/v1/openapi.json` serves the OpenAPI 3.1 contract, including request and response schemas for all management routes. For offline client generation, export the same contract from the repository with `node --input-type=module -e "import {apiContract} from './src/openapi.js'; console.log(JSON.stringify(apiContract))"`. The manager's `GET /api/v1/capabilities` identifies the caller's access level and which integrations are configured; it does not claim the cluster can schedule a driver.

| Client task | Backend behavior |
| --- | --- |
| Check Nomad connectivity | `GET /api/v1/integrations/nomad` distinguishes unconfigured, no leader and connected. Connected means the manager found a leader and could list jobs in its namespace. An upstream error returns 502; it is not an empty cluster. |
| Preview a change | Add `?dryRun=true` to the existing stage, start, update, rollback or stop POST, with the same body/revision. Hub validates settings and asks Nomad for a plan, without publishing an image or registering a job. The response includes requested count as `running`/`stopped`, pinned image, current revision, `schedulable` and placement failures. Staging plans zero instances; use a **start** preview to check placement. A preview never reserves capacity or a new UUID. |
| Apply after preview | Repeat the POST without `dryRun`, using the original revision. Migration start still needs `originalStopped: true`. A 409 with `code: "revision_conflict"` means to reload and review, not to overwrite. |
| Retry a new-device stage | Before the first POST, generate a random lowercase UUID and send it in `Idempotency-Key`, omitting `nodeId`. That UUID becomes the new device's stable identity. Retrying identical input returns `replayed: true` with the **current** revision/image; it never reverts later updates. Different input under the same key conflicts. For migrations send the existing `nodeId` alone and inspect it after a timeout. |
| Diagnose a deployment | Detail includes `requiresOriginalStopped`, pinned image, allocation/task state, restart counts when available, and `communicationEvidence`. `GET /api/v1/deployments/{nodeId}/evaluations` returns the latest 50 scheduler evaluations, newest first, with placement failure counts. A completed evaluation alone is not proof of control. |
| Inspect a rollout | `GET /api/v1/deployments/{nodeId}/rollout` returns the latest rollout only if its job version and namespace match the current job; otherwise `rollout` is `null`. Allocation rows can show the latest task-event type without returning log text. |
| Search devices | `GET /api/v1/deployments/directory` lists device IDs, names and versions without allocation/check reads. Concurrent fleet reads share one hydration pass and briefly reuse its result; writes always use fresh preconditions. |
| Review deployment history | `GET /api/v1/deployments/{nodeId}/history` projects the latest 50 job versions still retained by Nomad to driver version, image digest reference, requested state and revision. It does not expose raw job definitions or past settings. |
| Handle validation errors | Response bodies preserve `error` and add a stable `code` and optional `details`. For `invalid_settings`, `details.fields` contains `{field, code}` entries. Unknown runtime failures return a generic error; raw job payloads and driver logs are not part of this contract. |

**Long downloads and builds:** send `Prefer: respond-async` on the retain PUT or build POST. Supply a client-generated lowercase UUID in `Idempotency-Key` before sending the request. The response is `202 Accepted` with the operation record and a `Location` header. Poll `GET /api/v1/operations/{id}` until `succeeded`, `failed`, or `interrupted`; `GET /api/v1/operations` lists the most recent 50. Success identifies the retained release and digest. Retry the same request with the same key after a transport timeout. Reusing the key for different input returns `409 operation_key_conflict`.

The journal in `DRIVER_HUB_DATA_DIR/operations` is for **one running manager per data directory** and needs a filesystem supporting hard links and atomic rename. Up to four asynchronous acquisitions may run concurrently; the build worker still runs one build at a time. Restarted managers report unfinished operations as `interrupted`, never automatically replay them. Check the retained releases before initiating a new operation with a new key. Old keys remain reserved while their records are retained. Existing clients that omit `Prefer` keep the original synchronous behavior.

## Monitoring and failover

Linux Nomad clients need a healthy Docker task driver and access to VideoIPath, the device and Nomad Variables, and must run the image service (see [image distribution](#image-distribution)). Jobs constrain placement to the architectures both the driver image and the image service support. Hub stops a driver with SIGTERM and kills it after 5 seconds. Resources currently default to 500 MHz CPU and 256 MiB per task; qualify driver-specific requirements before production use.

Use datacenters containing only qualified clients. Architecture matching alone does not establish CPU variant compatibility, VLAN routing or spare capacity. Confirm both the actual device read and VideoIPath session on each eligible host, including after a cold pull. Digest-pinned jobs permit reuse of an exact local image; a cold client still needs the complete registry graph. A manifest HEAD checks the backing file and length, not every blob or its hash. Measure a warm restart with the registry down separately from a cold replacement with the manager absent.

An optional declaration extension, `"controlHealth":{"port":8080,"path":"/control"}`, tells Hub to register an HTTP check with Nomad service discovery. Use it **only** for a driver endpoint that returns success when both its VideoIPath session and device communication are working. The driver must listen on the declared container port. Hub stops a driver with SIGTERM and kills it 5 seconds later, so a driver must finish its shutdown within that time. Hub returns `driver-reports-connected` only for a recent successful check on the current running allocation, `check-failed` for a recent failure, and `unknown` without fresh evidence. Container liveness alone is not a control check.

A driver can independently report **Device connection** with an optional `"deviceHealth":{"port":8080,"path":"/device"}` declaration. **Not supported by this driver** means the deployed driver does not declare this endpoint; no Hub setting can enable it for that release. See the [external driver authoring guide](https://github.com/VideoIPath/VideoIPath_External_Drivers/blob/main/Drivers/RELEASING.md#device-connection-devicehealth) for the opt-in contract. Nomad polls it on the current allocation every 10 seconds with a 2-second timeout. Hub uses results younger than 30 seconds. The endpoint must be read-only and report the driver's own device-protocol contact, independently of the VideoIPath session. It can share a port with `/control`, but must have a distinct endpoint. Keep JSON responses within 2 KiB.

| Device endpoint response | Hub interpretation |
| --- | --- |
| HTTP 200 | Connected. Nomad discards the body of a 200. |
| HTTP 203 with `{"state":"connected"}` | Connected, with optional `detail` and `lastExchangeAt` (RFC 3339). |
| HTTP 503 with `{"state":"disconnected"}` | The driver explicitly reports loss of device contact. The same optional fields apply. Only include operator-safe text; never include credentials. |
| Probe timeout, generic error, stale or malformed result | No recent usable result. A release without `deviceHealth` reports no independent device status. |

### Added to VideoIPath

The **VideoIPath status reader** matches the SPEC‑23 node UUID to the configured device ID. A match establishes **Integrated**. Hub reads the device's lifecycle and alarm data from `status/devices` and its sync severity and reachability from `status/collector/inspect/nodeStatus`. A positive reachability observation displays as **OK**. Hub shows **In topology** only when the matching non-virtual `baseDevice` in `config/network/nGraphElements` has a visible `Topology` map entry. A device record or an in-sync driver can exist before placement. If topology data is unavailable, the confirmed inventory match still displays as **Integrated**.

Configure an optional dedicated account under **Environment → VideoIPath → Configuration → VideoIPath status reader** on a WSS site. Use an ad-hoc user with direct global `device:read` permission, or assign the built-in `device_access` role in the global domain. The account must be able to log in, read its current profile, the configured-device projections, and (for the role-based option) the `device_access` role's device verbs. Additional Inspect visibility is needed for placement and reachability. Unsupported permissions yield unknown, never “Not added.” Changing the site URL clears the reader.

The manager checks the API responses it needs without checking the VideoIPath version number. It reads `/rest/v2/data/config/devman/driverConfig/*%20where%20config.driver.name='spec23'/config/customSettings/com.nevion.spec23.node_id`, matches the exact UUID, and cross-checks configured device IDs and revisions against `driverConfig/*/config/driver/name`. Neither request fetches driver credentials. A complete authorized snapshot yields `verified` for one matching record or `not-added` for none. Ambiguity, incomplete visibility, an incompatible response, or a failed lookup yields `unknown` and a reason. The snapshot is shared across requests for ten seconds; neither indicator stays verified on stale evidence (30 seconds). Existing site-inherited jobs need no redeploy. Manually targeted jobs are not matched to the reader.

**Declaration schemaVersion 2** adds two constraints on non-secret string inputs, as defined in the [upstream author guide](https://github.com/VideoIPath/VideoIPath_External_Drivers/blob/main/Drivers/RELEASING.md#declaration-schemaversion-2). `enum` lists the only accepted values, compared exactly. `url` requires a URL in canonical form with one of `schemes`, optionally exactly `path`, and states `allowCredentials`, `allowQuery` and `allowFragment` explicitly. Hub checks every effective value against the declaration, whether the operator, the site's VideoIPath target or a default supplies it: in the setup form, and again before every start, update and rollback. A refused value names its reason (`url_scheme`, `url_path`, `url_credentials`, `url_query`, `url_fragment`, `url_invalid`, `not_in_enum`). For `ws://` registration, no `url` rule means `plaintext_not_declared`; a rule that omits `ws` means `url_scheme`. The shared cases in `test/fixtures/driver-config/` are the declaration contract both repositories test against.

Nomad's service scheduler restarts or reschedules the job without Hub intervention. Updates have no canaries. The job uses [`disconnect.stop_on_client_after`](https://developer.hashicorp.com/nomad/docs/job-specification/disconnect) (30 seconds) to have a disconnected client stop its task. This is **not hard fencing**: it depends on the Nomad agent still running and on synchronized clocks. If a driver survives a frozen agent or a management partition, two instances may compete for the same VideoIPath session. For sites requiring a strict single-writer guarantee, commission host or network fencing before enabling automatic takeover; a successful clean host-loss test does not prove partition safety.

Qualify orderly drain, hard host loss, loss of all server connectivity while the device remains reachable, and a frozen client agent separately. Measure last/first successful device reads and any overlap using an independent observer. Neither a `lost` allocation nor an empty allocation history proves physical termination. Losing the Nomad control plane can itself interrupt driver service. Keep approval, rollout status and driver-reported communication as separate signals.

### Optional active/passive deployments

Devices shows the requested replica count separately from current-version allocations Nomad reports running. Active and passive labels come from each allocation's fresh, complementary probes. A retiring allocation remains visible until exit is confirmed; missing checks on that allocation do not hide the successor. Multiple active reports are a conflict, not a confirmed owner. These observations do not authorize rollout completion or protocol changes. The detail page for a running replicated driver refreshes every four seconds. The Devices list and Nomad role checks keep their ten-second intervals.

For new drivers, use `driver-config.json` v3. Omit `standby` for a single-instance driver. If the image implements cooperative failover, declare `nomad-cas-v2` (Hub v0.2.11+). One driver release supports all three deployment sizes: the operator leaves `replicas` at 1 (default), or chooses 2 or 3 for one active driver and one or two standbys. Config v1/v2 and `nomad-lock-v1` are deprecated for new development but remain supported for existing releases, jobs and rollback. A protocol change is a driver implementation change, not a declaration rename.

A group requires distinct eligible clients. Each allocation has the same device ID but only the owner connects to VideoIPath. Standbys and the owner run and fail over with Hub offline; the Nomad servers must still have quorum. CAS uses the same variable path and write grant as the legacy protocol. It targets a usable successor within five seconds on a responsive cluster with a prepared standby; Hub health checks can take longer to reflect the new owner.

During a coordinated rollout, Nomad replaces at most one allocation at a time. Hub marks a replacement healthy only after fresh control and standby checks identify exactly one role: communicating owner or prepared standby. This uses Nomad's manual deployment health API, with the manager's `submit-job` permission. If Hub is offline the rollout waits and may hit Nomad's deployment deadline. A restarted Hub resumes any still-running rollout. A lost allocation remains listed as an unconfirmed exit independently of the current replicas’ checks.

Stop before switching between singleton and coordinated mode or changing coordinated protocols, including on rollback. If the job previously ran or its history is incomplete, independently verify that **all previous driver processes have exited** on their clients before confirming in the review dialog. For API clients, preview reports `requiresExitConfirmation: true`; send `replicasStopped: true` with the reviewed revision only after that verification. A job with a complete history at zero needs no confirmation.

On an ACL-enabled site, stage the device to get its UUID. Have the cluster administrator attach a **workload policy** to that specific job, group and task before starting it. For example, replace `UUID` and `default` with the actual device UUID and namespace in both places:

```hcl
namespace "default" {
  variables {
    path "driver-standby/UUID" { capabilities = ["write"] }
  }
}
```

```sh
nomad acl policy apply -namespace=default -job=driverhub-UUID -group=device -task=driver standby-UUID standby.hcl
```

Hub exposes the task's default workload identity only in coordinated mode. No management token belongs in driver settings. Missing lock permission or an unreachable Task API keeps replicas passive. Remove the workload policy and unused lock variable only after decommissioning all replicas. These leases do not fence delayed commands at the device.

### Planned driver updates

For a running version change, **Update** prepares an alternate client by default. Nomad selects a different eligible Linux client with compatible architecture and space for the driver. Sites must provide device and VideoIPath connectivity from those clients. Hub runs a short-lived batch task with the exact digest and Docker's injected init binary as its only command; it disables the image health check, gives the container no network, and supplies no driver settings or registration token. Successful exit confirms preparation in Docker, not just in the client registry. Preview plans the placement without starting that task.

If preparation fails, the existing job keeps running. Once preparation succeeds, Hub stages the new version at count zero, waits for the identified old task to finish, and starts the new version on the prepared client. After it runs, Hub removes the temporary client constraint only with a non-destructive plan, restoring ordinary Nomad failover placement. Activity waits for fresh success from the replacement's declared control/device checks; for drivers without checks, it confirms process state only.

If Hub restarts mid-handoff, it reconciles the saved revision and resumes from Nomad's recorded state. If the old allocation is missing or lost, Hub holds activation. For an interrupted handoff, inspect **Allocations**, reload the device, and use **Start** or repeat **Update** to the staged version with its current revision to resume. Select **Use a direct update instead** before preparing an update on a single-client site. For the opt-in synthetic acceptance test on a dedicated two-client cluster, add `DRIVER_HUB_TEST_PREWARM=1` to the active Nomad test environment.

## Import a local image

`PUT /api/v1/imports/{driverId}/{version}` verifies a prebuilt image and adds it to **retained releases**. Use a normal driver ID and SemVer, e.g. `meter/1.2.0`. Uploading does not run the driver, publish it upstream, or contact GitHub, Docker or Nomad. It requires an administrator; browser requests use the usual session cookie and `X-Driver-Hub-Request: 1`.

In **Drivers → Add custom driver → Import local image**, supply the archive, driver ID and version. Under **Optional details**, add configuration if the driver expects Hub to supply inputs or monitor a control health check. The verified release appears in the catalog as **Downloaded**, ready to set up.

Send a multipart form with:

- `image`: a **gzipped OCI image-layout tar** (up to 2 GiB compressed, 8 GiB expanded). Use a single manifest or a multi-platform index for one image, not a collection of separately tagged images. An ordinary Docker save archive without an OCI layout is not supported.
- `metadata` (optional): UTF-8 JSON (up to 256 KiB). `displayName` defaults to the driver ID. `source.commit` (full lowercase Git hash) and `source.directory` are independently optional provenance fields. Omitting `configuration` declares no driver inputs or control health check. Supply a declaration when the driver needs them.

For example, save this as `metadata.json`, substituting the actual source revision and configuration:

```json
{
  "displayName": "Meter",
  "source": { "commit": "0123456789abcdef0123456789abcdef01234567", "directory": "Drivers/Meter" },
  "configuration": {
    "schemaVersion": 1,
    "inputs": [{ "name": "deviceHost", "type": "string", "required": true, "env": "DEVICE_HOST" }]
  }
}
```

```sh
curl --fail-with-body -X PUT http://localhost:8080/api/v1/imports/meter/1.2.0 \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -F 'metadata=<metadata.json;type=application/json' \
  -F 'image=@image.oci.tar.gz;type=application/gzip'
```

The synchronous response contains the retained release and its `Location`: `201` for a new release, `200` for an identical retry, `409 release_conflict` if that driver/version already has different content. Retry with the same archive bytes and metadata; choose a new version for changed content. The manager computes the archive and configuration checksums, verifies the image graph, and records the image digest, platforms and `customer` origin. Only a completed import appears in `GET /api/v1/retained`. Use the ordinary deploy-form, staging, update and rollback endpoints from there.

After staging, an imported release is a normal Nomad-managed deployment. The same status, allocation, evaluation and history endpoints apply. Include `configuration.controlHealth` if the driver exposes a device-communication check; without it, the Hub can report process state but cannot verify device communication.

Allow temporary disk space in the manager data volume for both the compressed archive and verification scratch space. At most two imports run concurrently (`429` when busy). Oversized requests return `413`, an unsupported upload format `415`, and invalid release metadata or OCI content `422`. Partial imports are discarded; abandoned upload workspaces are cleaned when the manager restarts.

## Customer builds

In **Drivers → Add custom driver → Build from source**, upload a ZIP of the driver folder.
For example, zip `Drivers/Blackmagic/Videohub` itself or its contents. Include exactly one
`Dockerfile`, its build context, and a `driver-config.json` beside it (or supply the declaration
in the form). Limits: 9 MiB compressed, 64 MiB expanded, 4096 entries. No Git push is required.
API clients may send the base64 ZIP as `sourceZip` instead of `commit` and `directory`.

**Source builds are available in the standard installation but disabled on a new site.** An administrator enables them under **Administration → Settings → Configuration**. Both the UI and `POST /api/v1/builds` honor that saved choice. Existing sites keep their saved setting across upgrades.

The manager's Docker CLI/Buildx uses the `hub-compose` builder. Its rootless BuildKit worker communicates over a shared Unix socket, has its own cache volume, and exposes no TCP port or host Docker socket. The worker needs outbound access to the public source repository and any base-image registries. Its container permits nested namespaces, mounts and process sandboxing; use it for reviewed driver source. Builds export OCI archives to Hub, not to a registry.

If the switch is unavailable, check `docker compose ps` and `docker compose logs buildkit`, then `docker compose exec manager docker buildx du`. The host must support rootless BuildKit (unprivileged user namespaces). Restart the manager after restoring the worker: Hub checks builder availability at startup. Allow up to 30 minutes for a build when configuring proxy timeouts.

On a fresh host, `failed check for fsverity support` means the cache filesystem did not pass BuildKit's probe for optional file-integrity support. `currently, only the default worker can be used` is a BuildKit notice even with just one worker. Neither message requires action if the worker is healthy.

On Ubuntu 24.04 and other hosts that restrict unprivileged user namespaces with AppArmor, select a host-approved worker profile with `DRIVER_HUB_BUILDKIT_APPARMOR` in `.env`. For example, the following worker-only profile permits rootless namespaces without changing the kernel-wide policy:

```text
abi <abi/4.0>,
profile driver-hub-buildkit flags=(unconfined) {
  userns,
}
```

Install it as `/etc/apparmor.d/driver-hub-buildkit`, load it with `sudo apparmor_parser --replace /etc/apparmor.d/driver-hub-buildkit`, set `DRIVER_HUB_BUILDKIT_APPARMOR=driver-hub-buildkit`, and run `docker compose up -d` followed by `docker compose restart manager`.

`POST /api/v1/builds` with `driverId`, full Git `commit`, `directory` under `Drivers/` or `examples/`, and optionally `platform` (`linux/amd64` or `linux/arm64`). Hub uses `driver-config.json` at that same revision unless the admin provides the `configuration` declaration in the request. The driver directory must contain a self-contained Dockerfile/context. Buildx receives a pinned Git context and exports OCI locally. A successful build returns a retained release with `origin: "customer"` and a unique `0.0.0-local.…` version. It is deployable through the same API; nothing is published to GitHub or a public registry.

For a commissioning exercise before the first upstream packaged release exists, this is a build request for the [upstream Rust demonstration driver](https://github.com/VideoIPath/VideoIPath_External_Drivers/tree/f64a319caf5f27fd46ef2ce203c71e6aa63f3d4c/examples/rust_example). This revision was built and its OCI image verified during backend development. The example models an in-memory device, not physical equipment.

```json
{
  "driverId": "rust-example",
  "commit": "f64a319caf5f27fd46ef2ce203c71e6aa63f3d4c",
  "directory": "examples/rust_example",
  "configuration": {
    "schemaVersion": 1,
    "inputs": [
      {"name":"backendUrl","type":"string","required":true,"env":"VIDEOIPATH_URL"},
      {"name":"backendToken","type":"string","required":true,"secret":true,"env":"VIDEOIPATH_TOKEN"}
    ]
  }
}
```

Use the returned local version in the stage request. Set `backendUrl` to the test VideoIPath external driver WebSocket URL and pass a secret reference for `backendToken`. Stage first, provision the job-scoped Variable, then start. The example uses its default trust roots; a site-specific CA requires the driver's documented CA configuration. No control-health endpoint is declared here, so check application-level communication in VideoIPath.

## Verification

`npm test` runs API, integrity, concurrent retention and lifecycle tests. Set `DRIVER_HUB_TEST_DOCKER=1` to also build an OCI image and pull it into a fresh client from the image service container. Set `DRIVER_HUB_TEST_NOMAD` to a local Nomad executable to also start a disposable, loopback-only server, register a staged job and verify revision enforcement. These tests require no customer cluster or VideoIPath credentials.

`node --test test/active-nomad.test.js` exercises an **active Docker allocation** on an explicitly supplied test cluster. Set `DRIVER_HUB_TEST_ACTIVE_NOMAD` to its API URL, `DRIVER_HUB_TEST_IMAGE_HOST` to the address of its test distribution service, and `DRIVER_HUB_TEST_IMAGES_DIR` to that service's writable image directory. Optional settings: `DRIVER_HUB_TEST_NOMAD_TOKEN`, `DRIVER_HUB_TEST_NAMESPACE`, `DRIVER_HUB_TEST_DATACENTER`, `DRIVER_HUB_TEST_PLATFORM`. A Docker/Buildx-capable test runner builds two small HTTP probe images. The suite creates a unique job-scoped Nomad Variable containing a public marker, checks env and file delivery and the exact node UUID, waits for current-allocation check results after start/update/rollback, verifies stop, and removes its own job, Variable and images. It needs test-only Variable write/delete permissions in addition to the manager permissions. Run it only on a dedicated test installation. The synthetic probe makes no VideoIPath or device requests.

This standalone test constructs its own Nomad client; it does not inherit the site's `plainHttp` opt-in. Use HTTPS or a loopback address when passing a test token.

**Site acceptance:** use a test device and two eligible Nomad clients. Stage and start one approved driver, verify a real control read, update it and roll back with the same UUID. With the manager host powered off, fail the active driver host and verify that the cold client pulls the exact digest, reads its configuration and restores actual device communication. Record recovery time. Separately partition the old host's management network while its device network remains reachable and test site fencing. Only then claim the site meets its HA target.

**Backend handoff evidence:** a disposable Linux Nomad 1.10.5 client with Docker ran the synthetic active-allocation suite, including both forms of Variable delivery and check transitions for two image versions. The complete suite passed with the runtime tests enabled and run serially. Earlier lab runs also encountered intermittent staging/image-pull failures on the Windows/Docker Desktop shared-filesystem setup; their cause was not established. The passing run is a single-client lifecycle result, not a storage availability or partition-fencing qualification.

**Two-client planned-update measurement:** Two disposable Ubuntu VMs ran Nomad 2.1.1, Docker 28.5.2 and separate Hub image services on `127.0.0.1:5480`. A synthetic driver exchanged HTTP requests with one observer approximately every 50 ms. Each replacement image had 16 MiB of new, incompressible data; the manager-to-replica layer transfer was limited to 4 MiB/s. The table gives the median interval from the last old-version request to the first new-version request, three updates per cell.

| New image before update | Direct | Prewarm on B |
| --- | ---: | ---: |
| Absent from both client registries and Docker caches | 5.02 s | 0.87 s |
| In both client registries, not pulled by Docker | 0.82 s | 0.77 s |
| Already pulled by Docker on both clients | 1.06 s | 0.93 s |

All nine prewarmed updates started exactly one replacement on the prepared alternate node, released the pin without restarting it and left an unrelated probe on its original allocation. Only the cold-transfer case showed a clear reduction. This measures synthetic connectivity, not VideoIPath authentication or device synchronization. The update API waits for preparation and placement, so request duration is longer than the interruption.

**Three-client development trial:** With the manager stopped, Nomad rescheduled a synthetic driver to a different client and its HTTP control check passed. After the manager returned, successively smaller image-service packages rolled out across all three clients. Hub reported `starting` while a client was downloading and `ready` with all three checks passing. Each client served the second probe's exact manifest digest, and its running allocation passed the control check. This exercise used a stopped manager and a rescheduled probe, not a powered-off driver host, a proven empty Docker cache, or a physical device. Those cases remain part of site acceptance.
