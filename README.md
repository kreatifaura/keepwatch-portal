# Keepwatch Portal

A read-only web dashboard for one host monitored by Keepwatch, a
read-only host monitoring and alerting suite. The host pushes a
signed snapshot of what Keepwatch sees every 30 seconds. The portal checks the
signature, keeps the history, and shows it on a laptop or phone. If the
snapshots stop, it alerts you on Telegram.

It never connects to the monitored host and cannot change it.

For operators who already run Guardian Portal, a Keepwatch agent can also
send its signed snapshots to that portal as an additional site. This
repository is the standalone single-feed Keepwatch Portal distribution.
See the [Guardian Portal multi-site runbook](https://github.com/kreatifaura/gml-guardian-portal/blob/main/docs/multi-site.md).

## Who this is for

You run Keepwatch on a Linux server and want to see its state without
opening an SSH session: what is healthy, what alerted, who signed in, what is
banned, whether backups ran. You are comfortable running a container behind
an HTTPS reverse proxy.

## What you see

| Page | Shows |
|---|---|
| Posture | Overall health and open problems at a glance |
| Incidents | Alerts from the host, with your own notes and acknowledgements (stored in the portal only) |
| Host | CPU, memory, disk and other metrics against their thresholds |
| Edge traffic | HTTP traffic seen by the reverse proxy |
| Access & identity | SSH and identity-provider sign-ins |
| Bans | Permanent and Fail2Ban ban lists |
| Exposure | Outside-in checks of your public hostnames (optional, see below) |
| Network (UniFi) | UniFi devices and network, if Keepwatch monitors them |
| Backups | Backup runs and checks |
| Delivery & reports | Alert delivery and daily reports |
| Settings, System & releases, Audit log | Keepwatch's settings and versions, and the portal's own audit log (sign-ins, incident notes, exposure findings, watch alerts) |

## Requirements

- A server running Keepwatch with its portal feed enabled (see
  [Connect the monitored host](#connect-the-monitored-host)). The host needs a
  fixed outbound IPv4 address, because the portal only accepts snapshots
  from addresses you list.
- A machine for the portal: Docker, or Node.js 24 or later.
- An HTTPS reverse proxy in front of it (Traefik, Caddy, nginx and the like).
  Passkeys only work over HTTPS, except on `localhost`.
- Optional: Authentik forward auth or Tailscale Serve as an extra sign-in
  layer, and a Telegram bot for the "snapshots stopped" alert.

## Quick start (Docker)

```bash
# in a clone of this repository
cp .env.example .env        # then fill it in (see Configuration)
docker build -t keepwatch-portal .
docker run -d --name keepwatch-portal --env-file .env \
  -p 127.0.0.1:3000:3000 -p 127.0.0.1:3001:3001 \
  -v keepwatch-portal-data:/data keepwatch-portal
```

The image runs the tests while it builds. Then point your reverse proxy at
it:

| Port | What | Reached by |
|---|---|---|
| 3000 | Web UI | You, through the proxy |
| 3001 | Snapshot ingest (`POST /ingest`) only | The monitored host, through the proxy |
| 3002 | Web UI for `TAILSCALE_HOSTS` only (optional) | Tailscale Serve |

Each port serves only its own job: the UI ports never accept snapshots, and
the ingest port serves no UI. `GET /healthz` answers on ports 3000 and 3001.
Data (SQLite) is kept in `/data`; keep that volume.

**First sign-in.** Set `SETUP_TOKEN` to a random value of 24 characters or
more, open each address in `PORTAL_ORIGINS`, enter the token and register a
passkey. Each address has its own passkeys, because passkeys are bound to a
hostname. Once every address has one, remove `SETUP_TOKEN` and restart. You
can add more passkeys later while signed in.

[docs/coolify-deploy.md](docs/coolify-deploy.md) is a complete worked
example: Coolify, Authentik forward auth for the everyday address, and
Tailscale Serve as a break-glass address.

## Connect the monitored host

On the monitored host, as root, create the feed's signing key. The private key
never leaves the host; the portal only gets the public half.

```bash
sudo sh -c 'umask 077 && openssl genpkey -algorithm ed25519 -out /etc/keepwatch/portal-feed.key'
sudo openssl pkey -in /etc/keepwatch/portal-feed.key -pubout
```

Put the printed public key in the portal's `FEED_PUBLIC_KEY`, choose a host
id (up to 32 lowercase letters, digits and dashes) for `FEED_HOST_ID`, and put the
host's outbound IPv4 in `INGEST_ALLOWED_IPS`. Then give Keepwatch the same host
id and the portal's ingest URL, and start the `keepwatch-portal-feed` and
`keepwatch-portal-push` timers. Keepwatch's portal-feed runbook
(`docs/runbooks/10-portal-feed.md` in the `keepwatch` repository) has the exact
commands, and the snapshot format is in
[contract/portal-snapshot-contract.md](contract/portal-snapshot-contract.md).

A successful push logs `Keepwatch portal push: accepted seq …` on the host.

## Configuration

All settings are environment variables; [.env.example](.env.example) lists
them with comments. The portal refuses to start when a value is invalid.

| Variable | Purpose | Default |
|---|---|---|
| `FEED_PUBLIC_KEY` | The monitored host's Ed25519 public key (PEM, or its base64) | required |
| `FEED_HOST_ID` | The host id the snapshots must carry | required |
| `INGEST_ALLOWED_IPS` | Addresses or CIDR ranges allowed to send snapshots, comma-separated. Empty accepts none | empty |
| `TRUST_PROXY` | Read the client address from the proxy's `X-Real-Ip`. Set `true` only when ingest is reachable solely through that proxy | `false` |
| `MAX_CLOCK_SKEW_SECONDS` | How far a snapshot's time may differ from the portal's (10-600) | `120` |
| `PORTAL_ORIGINS` | Every address the UI is served on, comma-separated, `https://` except localhost | required |
| `AUTHENTIK_HOSTS`, `AUTHENTIK_USERNAME` | Hostnames that must arrive through Authentik forward auth as this user | off |
| `TAILSCALE_HOSTS`, `TAILSCALE_LOGIN`, `TAILNET_PORT` | Hostnames that must arrive through Tailscale Serve with this login, on their own port | off, `3002` |
| `SETUP_TOKEN` | Registers the first passkey on each address; remove after setup | unset |
| `WATCH_TELEGRAM_BOT_TOKEN`, `WATCH_TELEGRAM_CHAT_ID` | Telegram bot for the portal's own alerts. Use a different bot from Keepwatch's, so one failure can't silence both | off |
| `WATCH_SILENCE_SECONDS` | Alert when no valid snapshot has arrived for this long | `180` |
| `PROBE_HOSTS`, `PROBE_DOMAINS` | Turn on exposure checks for these hostnames, or for hostnames in these domains taken from Keepwatch's proxy routers | off |
| `PROBE_AUTH_HOSTS`, `PROBE_PUBLIC_HOSTS`, `PROBE_INTERVAL_SECONDS` | Your sign-in hostnames, hostnames meant to be public, and how often to check | none, none, `600` |
| `DISPLAY_TIMEZONE`, `DISPLAY_LOCALE` | Time zone (IANA name) and locale for times in the UI and alerts | `UTC`, `en-GB` |
| `DATA_DIR`, `SNAPSHOT_RETENTION_HOURS`, `METRIC_RETENTION_DAYS` | Where data is kept, and for how long | `/data`, `48`, `90` |

**Exposure checks** run from the portal's machine. Each check makes one plain
HTTPS and one HTTP request per hostname, without following redirects, so it
sees what an anonymous visitor sees. The watch bot alerts you when a hostname
that should require sign-in answers without it, when it asks for sign-in
again, and when its certificate is close to expiry. Hostnames that resolve to
private addresses are not probed.

## Security model

- **Nothing listens on the monitored host.** It pushes outbound, and the
  portal holds only the public key. A compromised portal can neither reach
  the host nor forge snapshots.
- **Ingest** accepts a snapshot only when all of these hold: it comes from an
  allowed address, it is signed by the configured key for the configured host
  id, its time is within the allowed skew, and its sequence number is higher
  than the last one.
- **The UI** refuses hostnames that are not in `PORTAL_ORIGINS` or not served
  on that port. It can require an upstream identity per hostname (Authentik or
  Tailscale) and always requires a passkey. A session only works on the
  hostname where it was created.
- **Read-only.** The portal never changes the monitored host. Planned changes
  will be proposals that you apply on the host yourself.

Not covered: keeping the portal itself available, a compromised Keepwatch host
(it signs whatever it sees), and protecting the portal's machine beyond what
your proxy and firewall do.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## What it does not do

- **One host per portal.** It trusts one key and one host id; run another
  portal for each further host.
- **No changes to the host.** Change proposals are planned but not built; the
  ingest reply always carries an empty `proposals` list.
- **Not a metrics database.** Snapshots are kept for 48 hours and metric
  series for 90 days by default.
- **No user accounts.** Access is passkeys per address, plus the optional
  Authentik or Tailscale layer.
- **Monitors nothing on its own,** apart from the exposure checks and the
  "snapshots stopped" alert. Everything else comes from Keepwatch.

## Development

Node.js 24 or later.

```bash
npm ci
npm test
npm run build
```

Run locally against the test fixture key (UI on :3000, ingest on :3001):

```bash
FEED_PUBLIC_KEY="$(cat test/fixtures/feed.pub.pem)" FEED_HOST_ID=example-host \
INGEST_ALLOWED_IPS=127.0.0.1 TRUST_PROXY=false DATA_DIR=./data \
PORTAL_ORIGINS=http://localhost:3000 \
SETUP_TOKEN=local-development-setup-token-000 npm start
```

| Path | What |
|---|---|
| `server/snapshot.ts` | Envelope and payload verification (pure) |
| `server/store.ts` | Sequence rules, storage, incidents, series |
| `server/ingest.ts` | Ingest listener (port 3001) |
| `server/ui.ts`, `auth.ts`, `api.ts` | UI listener: passkeys, read API, web app |
| `server/watch.ts` | "Snapshots stopped" alert |
| `server/exposure.ts` | Exposure checks |
| `web/` | React app |
| `test/` | Vitest; `fixtures/envelope.json` is real output of Keepwatch's feed |

## License

Apache License 2.0; see [LICENSE](LICENSE).
