# <img src="web/static/favicon.svg" width="32" height="32" alt=""> Driver Hub

**Deploy and monitor VideoIPath external drivers on your own Nomad cluster.** Download a release once, reuse it across devices, and see which drivers are running and which report a working connection.

**Project status: Experimental.** Driver Hub is currently intended for evaluation.

[Deploy with Docker Compose](#deploy-with-docker-compose) · [Default admin login](#default-admin-login) · [Product tour](#product-tour) · [Device status](#how-status-is-reported) · [Operations guide](OPERATIONS.md) · [Development](#development)

## Default admin login

On a fresh installation, open [http://localhost:8080](http://localhost:8080) on the Docker host and sign in with:

| Username | Default password |
| --- | --- |
| `admin` | `LicenseToDeploy!` |

**You must change the password on first login.** Enter the default password once, then choose and confirm a new password with at least 10 characters, including an uppercase letter and a digit. Hub confirms the change and keeps you signed in. Restarting or upgrading an existing installation does not reset its password.

## Deploy with Docker Compose

On the official Linux Compose installation, open **About → Enable one-click updates** as an administrator. Hub checks that it can update and roll back; it only installs a release after you choose **Update**. The bundled `updater` service has privileged access to the host Docker socket and installation directory. The web manager has neither mount. For manual-only updates, set `DRIVER_HUB_UPDATER_REPLICAS=0` in `.env` **before** starting Compose. [Existing installations and troubleshooting](OPERATIONS.md#managed-updates-from-about).

The standard installation is **Docker Compose**. The release image includes the manager, web app, Nomad image-service package, Docker CLI and Buildx. Compose starts a dedicated rootless BuildKit worker alongside the manager. **Driver source builds are off by default**; an administrator can turn them on under **Administration → Settings**, without rebuilding Hub or exposing the host Docker socket.

1. Download **`compose.yaml`** into an installation directory. Either copy works without a `.env`:
   - **Always the latest release:** the [`compose.yaml` on `main`](https://raw.githubusercontent.com/magnusoverli/driver-hub/main/compose.yaml) starts `ghcr.io/magnusoverli/driver-hub:latest`. `docker compose pull` then upgrades to each new release.
   - **One fixed release:** the `compose.yaml` in a [release's](https://github.com/magnusoverli/driver-hub/releases) **Assets** stays on that release's image, pinned by digest.

   ```sh
   curl -fsSLO https://raw.githubusercontent.com/magnusoverli/driver-hub/main/compose.yaml
   ```

   Without a published image, use the [local image build](#build-the-manager-image-locally) instead.
2. Optionally, create `.env` beside `compose.yaml`, with only the lines you need:

```dotenv
# By default the web interface is published on every interface and accepts sign-in over plain
# HTTP. Behind an HTTPS reverse proxy on this machine, keep it local and the cookie Secure:
# DRIVER_HUB_LISTEN_ADDRESS=127.0.0.1
# DRIVER_HUB_ALLOW_PLAIN_HTTP=false
# Override automatic address selection only if clients need a different download address:
# DRIVER_HUB_DISTRIBUTION_ADDRESS=hub.site.example
# Stay on one release instead of the latest.
# DRIVER_HUB_IMAGE=ghcr.io/magnusoverli/driver-hub:vX.Y.Z
```

3. For a private image, [sign Docker in to GHCR](OPERATIONS.md#registry-access) with an account that can read the package. Alternatively, [load the manager image from the release assets](OPERATIONS.md#installing-the-manager-from-a-release-asset). For the registry install, run:

```sh
docker compose pull
docker compose up -d
```

4. Once Hub is running, sign in with the [default admin login](#default-admin-login) to finish setup. The **Dashboard**'s **Environment** panel shows which connections still need configuring.

Under **Environment → Nomad → Configuration**, enter the Nomad API address and ACL token, then **Check and save**. Use a stable DNS name for the cluster VIP, such as `https://nomad.site.example:4646`. If the VIP changes, update its DNS record; Hub keeps the same address and token. Allocation log links use this same address. If your browser reaches Nomad through a different URL, set the web interface override under **Nomad jobs** on the same tab.

If Hub uses a literal IP, edit **Address** for the same cluster. A bare IP keeps the previous scheme and port. For plain HTTP, you can [approve the new address before cutover](OPERATIONS.md#moving-a-nomad-cluster) without editing Compose or restarting Hub. **Save** retains the token, device namespaces and VideoIPath settings; **Check and save** also verifies connectivity first. Choose **Switch to a different cluster** only when replacing the cluster.

On the same tab, leave **Hub download address** blank for automatic setup. Hub registers `driverhub-images`, a Nomad system job that caches and serves driver images on each eligible client. The Nomad page's **Overview** shows image distribution, the selected Hub address and healthy clients. Clients need TCP `5481` to the manager and TCP `5480` to each other.

By default Hub is reachable at `http://<host>:8080` and accepts sign-in over plain HTTP on a trusted network. For anything else, put an HTTPS reverse proxy in front (see [remote access](OPERATIONS.md#installation)). Using remote HTTP for Nomad credentials is a separate [trusted-network opt-in](OPERATIONS.md#site-setup-after-container-startup).

To [upgrade](OPERATIONS.md#upgrading-a-compose-installation), repeat the pull and start commands with the same volume. With the `compose.yaml` from `main` that moves to the latest release; with a release's own copy, download the new release's `compose.yaml` first. `docker compose down` stops Hub and keeps its data. Adding `-v` deletes accounts, settings, releases and images in the local volume; it does not remove Nomad jobs.

## Product tour

Driver Hub is a management and monitoring console for VideoIPath external drivers on Nomad. The side navigation lists the resources Hub manages (**Dashboard**, **Devices**, **Drivers**, **Activity**), the **Environment** they run in (**Nomad**, **VideoIPath**) and **Administration** (**Users**, **API tokens**, **Settings**, **About**).

![Driver Hub Dashboard](docs/screenshots/dashboard.png)

*Screenshots use the six demo devices from `npm run demo`, with illustrative upstream releases, downloads and image-distribution status.*

Every page is either a list or one resource's page, and they all work the same way:

- **Lists** have one toolbar (search, filters with counts, then options, the count shown and when it was updated), a dense table whose rows open the resource, and a row menu with the actions an operator can take. Filters and search live in the address.
- **Needs attention** counts affected devices once. The Dashboard and Devices list show the primary reason and how many others apply. Open the device to see every current reason, who reported it, when it was observed (if known), and where to inspect the evidence. A driver can be **Running** while its VideoIPath topology is out of sync.
- **A resource's page** has a header with its name, state and actions, a status strip of what Hub observes, and tabs: **Overview** first, details and history after it. Configuration is shown read-only; **Edit** opens it.
- **Actions match their risk.** Start, stop and restart ask for a one-line confirmation. A change to what runs (an update, a rollback or a configuration change) first shows Nomad's plan: the version, requested state and pinned image before and after, and whether Nomad can place it. Deleting asks you to type the name.
- **Viewers see everything an administrator sees**, including the environment's health, without the actions and configuration.

| Page | What it is for |
| --- | --- |
| **Dashboard** | Observed device states (each count opens the matching list), device contact, VideoIPath integration, and the source and reason for devices needing attention. Environment shows site readiness and usable Nomad clients. Change history lives in Activity. |
| **Devices** | One row per device with its observed **State** (Running, Starting, Failed, Stopped, Unknown), **Device connection**, **Combined driver check**, **VideoIPath status** and **VideoIPath connectivity** (when a status reader is configured), Nomad client and uptime. Select devices to **Start**, **Stop**, **Restart** or **Update to latest** together; each row's menu does the same for one device. |
| **Device page** | State, driver, version and node ID in the header, with **Start** or **Restart** and **Stop**, **Update to**, and a menu with **Edit configuration**, version change, rollback, rename, **Duplicate** and delete. The status strip separates the requested state, allocation, device connection, combined driver check, VideoIPath integration stage and VideoIPath reachability. Tabs: **Overview**, **Allocations** (Nomad task events and log links), **Events**, **Scheduler evaluations** and **Versions**. |
| **Drivers** | One row per driver with its latest version, availability, devices using it and devices **behind latest**. A driver's page has a summary strip, **Overview** (what the driver needs, how it connects and whether Hub can monitor it), **Versions** and **Devices**; each version has its own page with **Overview**, **Inputs** and **Devices**. Imports and source builds are under **Add custom driver**. |
| **Activity** | **Device changes**: every start, stop, restart, update, rollback, rename, creation and deletion made through Hub, with who made it and what became of it. Hub checks each accepted change in Nomad: **In progress** until that job version runs, then **Applied** (with the client), **Failed** (with Nomad's reason, or when it was not running 30 minutes later) or **Superseded** by a newer change. **Downloads and builds**: background acquisitions and their outcome. Both can be searched and filtered to what is in progress or needs attention. |
| **Nomad** | The connection, usable clients and image distribution in the status strip and **Overview**. **Clients** lists every Nomad client with its status, scheduling eligibility, the Hub drivers on it and its image service (this needs node read access for Hub's token). Administrators change the connection, the Hub download address and Nomad job options under **Configuration**. |
| **VideoIPath** | The driver endpoint and whether it answers, the driver token pool, the status reader and how many devices have been added. Administrators manage the **Token pool** and the **Configuration**. |
| **Administration** | **Users** and **API tokens** (lists with search and role filters), **Settings** (source builds, request timings and the manager's read-only startup settings) and **About**. |

**Creating a device:** **Add device** (or **New device** on a driver, or **Duplicate** on a device) opens one form with release, identity and configuration sections. **Create and start** asks Nomad to plan the job and, when nothing needs doing first, creates and starts it. A device that needs secrets in Nomad or replaces an external driver shows a review first and is created stopped; its page lists what to do before **Start**. Approve the device in VideoIPath under Inspect → Devices.

![Device page for Control room meter with a failing control check: one problem banner, the status strip and the configuration and details](docs/screenshots/device.png)

Hub applies a change against the revision you opened it for; if another operator has changed the device meanwhile, you get a conflict instead of overwriting their work.

**Updating a running driver:** Hub prepares the new image on a second Nomad client while the current driver keeps serving. Only after preparation succeeds does Hub stop the old driver, confirm its exit, and start the replacement on that client with the same device identity. Single-client sites can select **Use a direct update instead**. See [planned driver updates](OPERATIONS.md#planned-driver-updates).

**Hub owns the device; Nomad runs the job.** Choose **Save device without staging** to save a configured device before contacting its assigned cluster. Its name, configuration, requested state, selected image and rollback release remain in Hub if the job is purged or the cluster becomes unreachable. **Job missing** means Hub confirmed absence on the assigned target. **Create stopped job** restores that device's saved configuration; starting it is a separate decision. Switching clusters never moves a device. Nomad can still reschedule an existing job while Hub is offline.

Administrators can supply referenced secrets on the stopped device's **Overview** and read bounded stdout/stderr on **Allocations**, with the [corresponding Nomad permissions](OPERATIONS.md#deploy-and-migrate). VideoIPath approval and communication are reported independently of process state.

![Update plan for Studio 3 meter showing the change from version 1.3.0 to 1.4.0, the pinned image and Nomad's placement result](docs/screenshots/update-preview.png)

<details>
<summary><strong>See more of the interface</strong> — devices, events, drivers, activity and the environment</summary>

| Every device at a glance | Who changed it |
| --- | --- |
| ![Devices list with search, filters with counts, state, control check and client columns and row menus](docs/screenshots/devices.png) | ![A device's Events tab listing a restart by an operator, a start and its creation](docs/screenshots/events.png) |

| Investigate placement | Follow device changes |
| --- | --- |
| ![Scheduler evaluations for a device Nomad cannot place, with the constraints and resources that ruled out clients](docs/screenshots/evaluations.png) | ![Activity listing device changes across the site, with who made each and what became of it in Nomad: applied, in progress or superseded](docs/screenshots/activity.png) |

| Find a driver | Know what it needs |
| --- | --- |
| ![Drivers list with one row per driver, its latest version, availability, devices and devices behind latest](docs/screenshots/catalog.png) | ![Driver page with its summary strip and what the driver needs](docs/screenshots/driver.png) |

| Inspect a version | Restart devices together |
| --- | --- |
| ![Version page with its availability, monitoring, source and image digest](docs/screenshots/release.png) | ![Restarting two selected devices together, with a one-line confirmation](docs/screenshots/bulk-restart.png) |

| Check the cluster | Connect VideoIPath |
| --- | --- |
| ![Nomad page listing its clients with their status, scheduling eligibility, Hub drivers and image service](docs/screenshots/nomad.png) | ![VideoIPath page with the endpoint, token pool and status reader](docs/screenshots/videoipath.png) |

Also pictured: [a failing device in dark mode](docs/screenshots/device-dark.png) · [the Dashboard on a narrow screen](docs/screenshots/mobile.png) · [downloads and builds](docs/screenshots/downloads.png). Use <kbd>Ctrl</kbd> + <kbd>K</kbd> to jump to a page, release or device.

</details>

## How status is reported

**“Running” and “connected” answer different questions,** so Hub reports them separately. Each device's **Overview** lists its conditions with their state, last change and evidence:

| Condition | What Hub can verify |
| --- | --- |
| **Desired state** | Whether Hub asked Nomad to run one instance or none. |
| **Allocation** | Nomad reports the driver running on a client, and since when. The **Evaluations** tab explains when Nomad cannot place one. |
| **Combined driver check** | The release's `controlHealth` check on the current allocation passes or fails. A failure cannot identify which peer is unavailable. Without a declared check it shows **No check**; without a fresh result, **No result**. |
| **Device connection** | A driver declaring `deviceHealth` reports contact with the device independently of VideoIPath. A probe timeout does not prove disconnection. |
| **VideoIPath status** | **Not added** means no configured device matches the SPEC‑23 node ID. A match shows **Integrated** until Hub confirms the device is placed on the topology map, when it shows **In topology**. If inventory membership cannot be verified, Hub shows **Unknown**. |
| **VideoIPath connectivity** | **OK** means VideoIPath Inspect reports the device is reachable; **Unreachable** means it reports the opposite. Without a reachability observation, Hub shows **Unknown**; with confirmed absence from Inventory, it shows **Not added**. |

**Image availability** is a separate site-level check. Setting up a device publishes the verified OCI image. Each eligible client runs an image service, and its drivers pull from `127.0.0.1:5480`. With the manager offline, an existing service can serve its own copy or fetch from a peer that has the image. See [image distribution and readiness](OPERATIONS.md#image-distribution) for package upgrades, port requirements and troubleshooting.

## Installation and operations

| I want to… | Start here |
| --- | --- |
| Install Hub and connect a site | [Installation](OPERATIONS.md#installation) · [Nomad and VideoIPath setup](OPERATIONS.md#site-setup-after-container-startup) |
| Give an operator or script access | [Operator sign-in](OPERATIONS.md#operator-sign-in) · [API tokens](OPERATIONS.md#api-tokens) |
| Bring my own driver | [Import a local image](OPERATIONS.md#import-a-local-image) · [Build from source](OPERATIONS.md#customer-builds) |
| Replace an existing driver or automate changes | [Deploy and migrate](OPERATIONS.md#deploy-and-migrate) · [Client API contract](OPERATIONS.md#client-api-contract) |
| Qualify a site for failover | [Monitoring and failover](OPERATIONS.md#monitoring-and-failover) · [Site acceptance](OPERATIONS.md#verification) |

## Development

### Authoring a driver for Hub

Use the [upstream Driver Hub compatibility guide and checklist](https://github.com/VideoIPath/VideoIPath_External_Drivers/blob/main/Drivers/RELEASING.md#driver-hub-compatibility) for the image, input bindings, shutdown and control check. It covers Hub source builds as well as published releases. For sites running older Hub versions, these are the feature minimums through **v0.0.27**:

| Driver or site feature | First Hub version |
| --- | --- |
| Schema v2 `url` and `enum` validation; plaintext VideoIPath registration requires an explicit `ws` scheme | [v0.0.16](docs/releases/v0.0.16.md) |
| Deliver the site's public CA to an image declaring `VIDEOIPATH_CA_BUNDLE` | [v0.0.19](docs/releases/v0.0.19.md) |
| Verify Inventory membership by node UUID with a site reader on VideoIPath 2026.4.0 | [v0.0.20](docs/releases/v0.0.20.md) |
| Seed `DRIVER_DEVICE_LABEL` at creation; report VideoIPath label, lifecycle, connectivity and alarms separately from the driver check | [v0.0.26](docs/releases/v0.0.26.md) |

### Build the manager image locally

Before the first published release, or when testing a checkout, build the same runtime target yourself. In the installation `.env` described above, set `DRIVER_HUB_IMAGE=driver-hub:local`, then run from the repository root:

```sh
docker build --target runtime -t driver-hub:local .
docker compose pull buildkit
docker compose up -d --pull never
```

Maintainers: [publish a versioned manager image](OPERATIONS.md#publishing-a-manager-release). This is separate from building or publishing a device driver.

### Try it locally

To explore six seeded devices without a cluster, use **Node.js 22.17+ and npm 11+** in a checkout:

```sh
npm ci
npm --prefix web ci
npm --prefix web run demo
```

Open **[localhost:4182](http://localhost:4182)** and sign in with the details printed in the terminal. Under **Devices → Studio 3 meter**, choose **Update to 1.4.0** to see Nomad's plan for a version change against the stand-in Nomad cluster.

The Node.js manager serves the SvelteKit web app and `/api/v1` on the same origin. The running manager exposes its OpenAPI 3.1 contract at `/api/v1/openapi.json`. The [frontend guide](web/README.md) covers the dev server, generated types and browser tests.

| From the repository root | Purpose |
| --- | --- |
| `npm test` | Run backend API, integrity, distribution and lifecycle tests. [Docker and Nomad tests](OPERATIONS.md#verification) are opt-in. |
| `npm run web:build` | Build the frontend into `web/build` for the manager to serve. Install web dependencies first with `npm --prefix web ci`. |
| `npm run web:verify` | Check the API contract, formatting, lint, types, unit and component tests, and end-to-end behavior. |

<details>
<summary><strong>Running the backend from source</strong></summary>

With Node.js 22+, run `npm ci` and `npm start`. The same first-login credentials apply; to provision a private password instead, see [operator sign-in](OPERATIONS.md#operator-sign-in). The API defaults to `127.0.0.1:8080`; `PORT` changes the port and `DRIVER_HUB_DATA_DIR` changes the data directory (default `~/.driver-hub`). A source checkout does not include the packaged image service; use the Hub container to exercise real image distribution.

For a release's path through the backend, start with [`src/catalog.js`](src/catalog.js) and [`src/images.js`](src/images.js). For a device change, follow [`src/deployments.js`](src/deployments.js) through the [job definition](src/job.js) to the [Nomad client](src/nomad.js).

</details>

## Project status

The manager and web app support release acquisition, verified image distribution, per-device lifecycle operations and site administration. The [public VideoIPath external driver repository](https://github.com/VideoIPath/VideoIPath_External_Drivers) has adopted the optional per-driver release convention consumed by Hub. Driver Hub remains an independent project.

**Verified in development:** A three-client Nomad trial rolled out smaller replacement image-service packages, verified the probe manifest on every client, and rescheduled a synthetic driver with the manager stopped. Its HTTP check passed.

**Still to qualify on site:** With the management host unavailable, fail the active driver host and verify that a cold replacement pulls the pinned image, keeps its configuration and `node_id`, and restores actual device communication. Separately test a network partition: under the [external driver protocol](https://github.com/VideoIPath/VideoIPath_External_Drivers/blob/main/examples/rust_example/docs/PROTOCOL.md), two processes with the same node ID can displace each other. A desired count of one does not prove safe takeover. No recovery-time target has been agreed.

<details>
<summary><strong>Application definitions</strong></summary>

| Term | Meaning |
| --- | --- |
| Driver | Software that connects VideoIPath to a device. Its catalog identity identifies the software, not a particular device. |
| Release | A maintainer-published version of one driver. Its OCI digest identifies the exact image. |
| Customer build | A locally deployable image with its own source revision and digest, even when built from the same tag as a maintainer release. |
| Deployment | The persistent association between a device, its stable VideoIPath `node_id`, its configuration and the selected image. |
| Running instance | The process Nomad runs for a deployment. A replacement uses the same deployment identity. |
| Recovery | Communication between VideoIPath and the device has returned. A running container alone does not establish recovery. |

</details>

<details>
<summary><strong>Decision record and upstream convention</strong> — interview items 1–15</summary>

| Interview item | Decision and consequence |
| --- | --- |
| 1. Deployment unit | Download a release once and reuse it across devices. Each device gets its own configured instance and can be updated independently. |
| 2. Availability | Recover control automatically after process or host failure. Driver loss interrupts control and can leave monitoring or alarms stale. Media still processed by the device under its last configuration is outside the driver recovery path. |
| 3. Nomad boundary | The customer operates Nomad and supplies a stable API address. Hub submits and observes jobs; Nomad schedules and recovers workloads without Hub being online for each restart. |
| 4. Ownership | [Driver Hub](https://github.com/magnusoverli/driver-hub) is a private, independent project, not an official upstream component or fork. |
| 5–7. Distribution | Prefer versioned maintainer images. Administrators may also build pinned source and run those builds in production; nothing is published upstream. |
| 8–10. Connectivity and distribution (revised) | Hub needs internet access for upstream discovery and download. The earlier disconnected-installation requirement is superseded. Hub distributes images to eligible clients without integrating a customer registry. |
| 11. Release discovery | Discover updates per driver using the upstream release convention, independently of unrelated repository changes. |
| 12. Approval | Approval stays in VideoIPath. Report Nomad process state separately from driver communication. |
| 13. Migration | Keep the existing `node_id`. Stage the replacement, stop the original, start the replacement, then verify control. To revert, stop the replacement before restarting the original. |
| 14. Configuration | Releases declare input types, requirements, defaults, secret fields and delivery bindings. Customer values stay local and are validated against the target release before cutover. |
| 15. Image distribution | Hub manages a service on each eligible client. Drivers pull locally; no separate registry or per-driver image host is required. Hub selects the manager download address automatically, with an optional override. |

**Upstream convention (items 11 and 14).** `drivers/rust-example/v0.3.0` was the first upstream driver release using the convention. See [Authoring a driver for Hub](#authoring-a-driver-for-hub) for the current guide and minimum Hub versions.

Preserve the interview numbers when revising a decision; add subsequent decisions with the next available number.

</details>
