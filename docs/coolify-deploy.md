# Deploying the Keepwatch Portal on Coolify (the portal host)

## Addresses

| Address | Who uses it | Path | Checks |
|---|---|---|---|
| `https://portal.example.com` | You, every day | Coolify Traefik → Authentik forward auth → portal :3000 | Authentik sign-in, then portal passkey |
| `https://portal-host.<tailnet>.ts.net` | You, break-glass (the monitored host or Authentik down) | Tailscale Serve → `127.0.0.1:3002` | Tailscale identity + device, then portal passkey |
| `https://ingest.example.com:8443/ingest` | The monitored host only | Coolify Traefik `:8443` → portal :3001 | Keepwatch host IP allowlist, Ed25519 signature |

Port 3001 serves only ingest; ports 3000 and 3002 never accept snapshots. Each
route has its own listener: port 3000 (Traefik) answers only the public
hostname, and port 3002 (Tailscale Serve) answers only the tailnet hostname, so
a request that reaches one listener cannot claim the other route's hostname
and its identity header. The portal also refuses any hostname not in
`PORTAL_ORIGINS`, refuses `portal` requests without the expected Authentik
user header, and refuses tailnet requests without the expected Tailscale login
header, so a missing proxy rule fails closed.

The Authentik header is trusted because only Traefik can reach port 3000. Give
the portal its own Docker network shared only with Coolify's proxy and the
Authentik outpost, so other containers on the server cannot connect to it and
send their own `X-authentik-username`.

**Upgrading from a single UI port:** move the Tailscale Serve target and the
port mapping from 3000 to 3002 (sections 6 and 7), then redeploy.

## 1. DNS (Route 53, `example.com` zone)

| Name | Type | Value | TTL |
|---|---|---|---|
| `portal` | A | The portal host's public IPv4 | 300 |
| `ingest` | A | The portal host's public IPv4 | 300 |

Route 53 does not proxy, so the monitored host's real IP reaches the ingest allowlist.
Both certificates come from Coolify's existing Let's Encrypt HTTP challenge.

## 2. Network allowlist on the portal host

Three layers restrict `:8443` to the monitored host's outbound IPv4:

| Layer | Where |
|---|---|
| OCI security list | Ingress rule: stateful, TCP, source `<Keepwatch host IPv4>/32`, destination port `8443` |
| Traefik | `guardian-ingest-ip` allowlist middleware (labels in section 7) |
| Portal | `INGEST_ALLOWED_IPS` |

Check that no security list rule or network security group on the portal host's
VNIC opens 8443 (or all ports) to `0.0.0.0/0`: rules from both are combined, so
one broad rule anywhere opens the port. Ports 80 and 443 stay as they are for
Coolify.

The host firewall needs no change. Coolify's proxy is a Docker container, and
Docker forwards published ports around the host's `INPUT` rules (iptables or
firewalld), so opening or closing 8443 there has no effect. For a fourth,
host-level layer, use Docker's `DOCKER-USER` chain, and persist it yourself
because it is lost on reboot:

```bash
sudo iptables -I DOCKER-USER -p tcp -m conntrack --ctorigdstport 8443 ! -s <Keepwatch host IPv4> -j DROP
```

## 3. Coolify proxy

Coolify → Servers → the portal host → Proxy → edit the Traefik configuration:

- add to `command`: `- '--entrypoints.ingest.address=:8443'`
- add to `ports`: `- '8443:8443'`

Restart the proxy, then add a dynamic configuration file `guardian-tls.yaml`:

```yaml
tls:
  options:
    tls13:
      minVersion: VersionTLS13
```

## 4. Authentik (on the monitored host, `auth.example.com`)

1. Applications → Providers → Create → **Proxy Provider**.
   - Name: `Keepwatch Portal`
   - Authorization flow: your explicit-consent or default flow
   - Mode: **Forward auth (single application)**
   - External host: `https://portal.example.com`
   - Token validity: `hours=12` (matches the portal's idle timeout)
2. Applications → Applications → Create.
   - Name `Keepwatch Portal`, slug `guardian-portal`, provider `Keepwatch Portal`.
   - Policy / Group / User bindings: bind **only your user**. Without a
     binding every Authentik user would pass this step.
3. Make sure your Authentik login itself uses a passkey (WebAuthn
   authenticator stage) or at least TOTP. This is the first of the two checks.
4. Applications → Outposts → Create.
   - Name `the portal host`, type **Proxy**, integration **none** (manual
     deployment), applications: `Keepwatch Portal`.
   - Open "View deployment info" and copy the token.

## 5. Authentik outpost container (on the portal host)

Run the outpost next to the portal so Traefik can ask it locally. In Coolify:
New resource → Docker Image → `ghcr.io/goauthentik/proxy:<your Authentik
version>` (match the server version exactly).

- Container name / network alias: `authentik-outpost`, on the same Coolify
  network as the portal.
- Environment:
  - `AUTHENTIK_HOST=https://auth.example.com`
  - `AUTHENTIK_INSECURE=false`
  - `AUTHENTIK_TOKEN=<token from step 4>` (secret)
- No port mappings.
- Container labels (only the outpost's own callback path on `portal`):

  ```text
  traefik.enable=true
  traefik.http.routers.guardian-outpost.rule=Host(`portal.example.com`) && PathPrefix(`/outpost.goauthentik.io/`)
  traefik.http.routers.guardian-outpost.entrypoints=https
  traefik.http.routers.guardian-outpost.tls=true
  traefik.http.routers.guardian-outpost.tls.certresolver=letsencrypt
  traefik.http.routers.guardian-outpost.service=guardian-outpost
  traefik.http.services.guardian-outpost.loadbalancer.server.port=9000
  ```

If the monitored host is down the outpost cannot complete new sign-ins and `portal`
fails closed. That is expected: use the break-glass address.

## 6. Tailscale (break-glass)

1. Install Tailscale on the portal host, your laptop and your phone. The monitored host
   does **not** join. In the admin console enable MagicDNS and HTTPS
   certificates, and disable key expiry for the portal host.
2. Note the portal host's name (`portal-host.<tailnet>.ts.net`) and your login as
   shown in the admin console (for `TAILSCALE_LOGIN`).
3. After the portal is deployed:

   ```bash
   sudo tailscale serve --bg --https=443 http://127.0.0.1:3002
   ```

Tailscale Serve adds `Tailscale-User-Login` for requests from your own
devices; the portal checks it. Tagged devices do not send it and are refused.

## 7. The portal application

1. New resource → Application → this Git repository, build pack **Dockerfile**.
2. Domains: leave empty; routing comes from the labels below.
3. Ports Mappings: `127.0.0.1:3002:3002` (the tailnet listener, for
   Tailscale Serve only). Do not publish 3000 or 3001; Traefik reaches them
   over the Docker network.
4. Persistent storage: volume at `/data`.
5. Container labels (replace Coolify's generated Traefik labels):

   ```text
   traefik.enable=true

   traefik.http.routers.guardian-ui.rule=Host(`portal.example.com`)
   traefik.http.routers.guardian-ui.entrypoints=https
   traefik.http.routers.guardian-ui.tls=true
   traefik.http.routers.guardian-ui.tls.certresolver=letsencrypt
   traefik.http.routers.guardian-ui.middlewares=guardian-authentik
   traefik.http.routers.guardian-ui.service=guardian-ui
   traefik.http.services.guardian-ui.loadbalancer.server.port=3000
   traefik.http.middlewares.guardian-authentik.forwardauth.address=http://authentik-outpost:9000/outpost.goauthentik.io/auth/traefik
   traefik.http.middlewares.guardian-authentik.forwardauth.trustForwardHeader=true
   traefik.http.middlewares.guardian-authentik.forwardauth.authResponseHeaders=X-authentik-username,X-authentik-groups,X-authentik-email,X-authentik-name,X-authentik-uid

   traefik.http.routers.guardian-ingest.rule=Host(`ingest.example.com`)
   traefik.http.routers.guardian-ingest.entrypoints=ingest
   traefik.http.routers.guardian-ingest.tls=true
   traefik.http.routers.guardian-ingest.tls.certresolver=letsencrypt
   traefik.http.routers.guardian-ingest.tls.options=tls13@file
   traefik.http.routers.guardian-ingest.middlewares=guardian-ingest-ip
   traefik.http.routers.guardian-ingest.service=guardian-ingest
   traefik.http.middlewares.guardian-ingest-ip.ipallowlist.sourcerange=<Keepwatch host IPv4>/32
   traefik.http.services.guardian-ingest.loadbalancer.server.port=3001
   ```

   `authResponseHeaders` makes Traefik overwrite any `X-authentik-*` header a
   visitor sends with the value Authentik returns.

6. Environment variables: copy `.env.example`. Secrets:
   `WATCH_TELEGRAM_BOT_TOKEN`, `SETUP_TOKEN`. Set:
   - `FEED_PUBLIC_KEY` from the monitored host (Keepwatch runbook 10).
   - `INGEST_ALLOWED_IPS` = the monitored host outbound IPv4.
   - `PORTAL_ORIGINS=https://portal.example.com,https://portal-host.<tailnet>.ts.net`
   - `AUTHENTIK_HOSTS=portal.example.com`, `AUTHENTIK_USERNAME=<your Authentik username>`
   - `TAILSCALE_HOSTS=portal-host.<tailnet>.ts.net`, `TAILSCALE_LOGIN=<your tailnet login>`
   - `SETUP_TOKEN` = output of `openssl rand -base64 32`.
   - `TRUST_PROXY=true`.
7. Deploy. The build runs the test suite and fails if it does not pass.
8. Container hardening (Coolify → Advanced → Custom Docker Options):

   ```text
   --read-only --tmpfs /tmp:rw,noexec,nosuid,size=16m --cap-drop=ALL --security-opt=no-new-privileges
   ```

   The portal writes only to the `/data` volume and needs no Linux
   capabilities. The `Dockerfile` pins both base images by digest; update
   the digest deliberately (see the comment at the top of the `Dockerfile`)
   to pick up Node.js and Debian security fixes.

## 8. First sign-in: register both addresses

Passkeys belong to one hostname, so each address needs its own.

1. Laptop, `https://portal.example.com`: sign in to Authentik, enter the setup
   token, create a passkey. Save the eight recovery codes in your password
   manager — they are shown once and work on both addresses.
2. Laptop on Tailscale, `https://portal-host.<tailnet>.ts.net`: enter the setup
   token again and create the break-glass passkey.
3. Phone: on each address, sign in with your synced passkey if your password
   manager syncs it; otherwise sign in with one recovery code and use System &
   releases → Passkeys → Add passkey.
4. Remove `SETUP_TOKEN` from Coolify and redeploy. From then on a new passkey
   can only be added from a signed-in session on that address.

## 9. Verify

- From the monitored host: `curl -sS https://ingest.example.com:8443/healthz` returns
  `{"ok":true}`. From any other network, `nc -vz -w 5 ingest.example.com 8443`
  times out; if it succeeds, a rule is still open to everyone.
- `https://portal.example.com` in a private window goes to Authentik first;
  after Authentik, the portal asks for its passkey.
- Break-glass: with Tailscale on, the tailnet address works without Authentik;
  with Tailscale off, it does not resolve to anything you can reach.
- Stop the push timer on the monitored host for four minutes: the watch bot alerts,
  and alerts again when it resumes.
