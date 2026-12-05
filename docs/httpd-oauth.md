# Protect oJobHTTPd services with OAuth 2.0

Use `((oauth))` on `(httpdService)` to protect a REST or generic HTTP handler with access tokens from Keycloak or another trusted issuer. OpenAF validates the token and enforces the service's required scopes before either `execPre` or `execURI` runs.

## Configure a service

```yaml
include:
- oJobHTTPd.yaml

ojob:
  daemon: true

todo:
- (httpdStart): 17880
  ((host)): 127.0.0.1
- (httpdService): 17880
  ((uri)): /api/status
  ((oauth)):
    issuer: https://sso.example.org/realms/openaf-mcp
    resource: https://api.example.org/api/status
    jwtProfile: keycloak
    scopesSupported: [api:read]
    requiredScopes: [api:read]
  ((execURI)): |
    if (request.uri !== uri) return ow.server.httpd.reply("", 404)
    if (request.method !== "GET") return ow.server.httpd.reply("", 405, __, { Allow: "GET" })
    return ow.server.httpd.reply({ status: "ready", principal: auth.principal })
```

Set `issuer` to the exact Keycloak realm issuer. Configure a separate client or dedicated client scope for this API, and add an audience mapper that puts `https://api.example.org/api/status` in the access token's `aud` claim. Enable the `api:read` client scope and grant it to the authorized callers. Use `audience` explicitly when your provider uses a different identifier for this same resource. Distinct resources, including MCP and REST routes, should have distinct audiences.

The server checks every method it receives for the service. oJobHTTPd can also dispatch descendants of the configured path to the handler. This example explicitly limits its response to `GET /api/status`. Use a separate `httpdService` for operations that require a different scope policy.

The handler receives a server-generated `auth` object with the issuer, subject, stable principal, audience, scopes and expiration. Use `claimAllowlist` for additional verified claims. The example deliberately returns the principal. Applications can use it internally for ownership without returning it. The original bearer header is removed before the handler runs.

If the service inherits a legacy browser pre-handler from `HTTP Default Auth`, set `((execPre)): ""` on the OAuth service to use bearer authorization without that pre-handler. Configure native OAuth in YAML on this shortcut. The `OJOB_MCP_OAUTH_*` environment settings apply to MCP. Generic HTTP services use the same [core validation options](https://github.com/OpenAF/openaf/blob/t8/docs/oauth-resource-server.md#configuration), including explicit introspection mode and the `clientSecretEnv` or `clientSecretSec` references.

## Route HTTPS and public metadata

Forward `/api/status` and `/.well-known/oauth-protected-resource/api/status` to the listener. Deliver the original `Authorization` header for the API, and allow public access to the metadata path. Public URLs follow `resource` even if an ingress rewrites the upstream path. Set `metadataRoute` when the internal metadata path differs.

If OAuth2 Proxy also serves browser applications, use the same route split as in the [OAuth2 Proxy and Keycloak guide](mcp-oauth2-proxy.md). Route both API paths directly to OpenAF and scope browser login redirects to the browser host. Forward OpenAF's HTTP status and `WWW-Authenticate` header. HTTP 401 covers missing or invalid credentials, and a valid token without `api:read` receives HTTP 403.

## Run the Keycloak development fixture

The fixture was checked against Keycloak 26.8.2 and OpenAF 20261205 for public metadata, audience isolation, missing credentials, insufficient scope, and an authorized response.

Start the existing Keycloak Compose service and run the [complete HTTP service job](../examples/oauth/keycloak/http-service.yaml). Its HTTP listener and the Keycloak fixture bind to loopback. The imported realm contains the dedicated demonstration client and API audience mapper.

```sh
docker compose -f examples/oauth/keycloak/compose.yaml up -d
ojob examples/oauth/keycloak/http-service.yaml
```

In another terminal, confirm discovery and check requests with and without `api:read`. These commands use the imported development credentials and `jq`.

```sh
API=http://127.0.0.1:17880/api/status
KEYCLOAK=http://127.0.0.1:18080/realms/openaf-mcp

curl -fsS http://127.0.0.1:17880/.well-known/oauth-protected-resource/api/status
curl -si "$API"

TOKEN=$(
  curl -fsS "$KEYCLOAK/protocol/openid-connect/token" \
    --user 'openaf-http-machine:development-only-http-secret' \
    --data 'grant_type=client_credentials' | jq -er .access_token
)
curl -si -H "Authorization: Bearer $TOKEN" "$API" # HTTP 403

TOKEN=$(
  curl -fsS "$KEYCLOAK/protocol/openid-connect/token" \
    --user 'openaf-http-machine:development-only-http-secret' \
    --data 'grant_type=client_credentials' --data 'scope=api:read' | jq -er .access_token
)
curl -fsS -H "Authorization: Bearer $TOKEN" "$API" # HTTP 200
unset TOKEN
```

The OAuth-aware MCP client is optional for this HTTP API. A script, service, or other OAuth client can obtain an access token from the configured provider and send it as a bearer credential.
