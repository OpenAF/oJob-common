# Protect oJob MCP and HTTP services with OAuth

Configure an external authorization server to issue access tokens for your service, then add `((oauth))` to an HTTP shortcut. OpenAF validates JWTs against the provider's public keys or checks opaque tokens with the provider's introspection endpoint.

| Mode | Configuration | Validation |
| --- | --- | --- |
| Unauthenticated | No authentication arguments | Requests are served anonymously. |
| Static bearer | `authtoken` or `OJOB_MCP_AUTH_TOKEN` | Compare against a configured shared token. |
| External validator | `authapiurl` or `OJOB_MCP_AUTH_API_URL` | Call the validator. It takes precedence if both legacy options are set. |
| Native JWT | `oauth` with `validation: jwt` or omitted | Check a signed, resource-bound access token locally with cached public keys. |
| Native introspection | `oauth` with `validation: introspection` | Check an opaque access token and its audience at the trusted provider. |

Native OAuth requires an OpenAF build containing `ow.server.httpd.oauthResourceServer` and the HTTP dispatch and route-reservation APIs delivered with it. The implementation was built and tested as OpenAF `20261205` from the updated `t8` source. Use feature presence to identify a compatible build. Install OpenAF before upgrading oJob-common for native OAuth. The package's existing OpenAF dependency floor remains appropriate for legacy configurations.

To migrate from a static or external validator, provision the audience and scopes at the authorization server, remove the legacy token/validator settings from the endpoint and environment, then add the OAuth map. An ambiguous native and legacy configuration fails at registration. STDIO uses its existing authentication and workflow behavior.

## Minimal MCP server

```yaml
include:
- oJobMCP.yaml

ojob:
  daemon: true

todo:
- (httpdStart): 17878
- (httpdMCP): 17878
  ((uri)): /mcp
  ((oauth)):
    issuer: https://id.example.org/realms/mcp
    resource: https://mcp.example.org/mcp
  ((fnsMeta)):
    ping:
      description: Check MCP connectivity
      inputSchema:
        type: object
  ((fns)):
    ping: Ping

jobs:
- name: Ping
  exec: |
    args.text = "PONG!"
```

Run `ojob examples/oauth/minimal.yaml` in the package checkout after replacing the example issuer and resource. The provider must issue RFC 9068 access tokens with the public resource URL in `aud`. This configuration advertises discovery at `https://mcp.example.org/.well-known/oauth-protected-resource/mcp`. Forward the MCP and discovery paths to the same OpenAF listener. The ingress may rewrite the internal paths. Configure `metadataRoute` when the listener receives a different well-known path from the advertised public path.

## Configuration reference

Both `(httpdMCP)` and `(httpdService)` accept the core options below in the `((oauth))` map. The environment column lists MCP's `OJOB_MCP_OAUTH_` suffixes. The generic HTTP shortcut takes the YAML map directly. For MCP, the presence of a map or any listed environment variable enables OAuth. YAML fields take precedence individually, and environment values supply omitted fields. Leaving both sources absent preserves the current mode.

| YAML | Environment suffix | Meaning |
| --- | --- | --- |
| `issuer`, `resource` | `ISSUER`, `RESOURCE` | Required exact issuer and public resource URL. |
| `audience` | `AUDIENCE` | Defaults to `resource`. Override for the provider's equivalent identity for this API. |
| `validation`, `discovery` | `VALIDATION`, `DISCOVERY` | `jwt` and `true` by default. Choose `introspection` explicitly. |
| `metadataURL`, `jwksURI`, `introspectionURL` | `METADATA_URL`, `JWKS_URI`, `INTROSPECTION_URL` | Optional trusted authorization infrastructure URLs. |
| `discoveredEndpointOrigins` | `DISCOVERED_ENDPOINT_ORIGINS` | Additional trusted origins for discovered validator URLs. |
| `scopesSupported`, `requiredScopes` | `SCOPES_SUPPORTED`, `REQUIRED_SCOPES` | Advertised and enforced scopes, independently configured. |
| `algorithms`, `jwtProfile` | `ALGORITHMS`, `JWT_PROFILE` | JWT algorithm allowlist (`RS256`) and token type profile (`rfc9068`, `keycloak`, `typed`, `entra-v2-delegated`, `entra-v2-app`). |
| `accessTokenClaim`, `accessTokenValue` | `ACCESS_TOKEN_CLAIM`, `ACCESS_TOKEN_VALUE` | Required exact discriminator for the explicit `typed` profile. |
| `scopeClaim`, `claimAllowlist` | `SCOPE_CLAIM`, `CLAIM_ALLOWLIST` | Permissions claim (`scope`) and additional verified claims to expose (empty). |
| `clockSkew`, `allowLoopbackHTTP` | `CLOCK_SKEW`, `ALLOW_LOOPBACK_HTTP` | JWT clock grace in seconds (30) and explicit development exception (false). |
| `timeoutMs`, `maxResponseBytes`, `maxTokenBytes` | `TIMEOUT_MS`, `MAX_RESPONSE_BYTES`, `MAX_TOKEN_BYTES` | Provider request timeout and response/token bounds (3000 ms, 262144 bytes, 16384 bytes). |
| `jwksCacheTTL`, `maxJwksKeys`, `refreshCooldownMs` | `JWKS_CACHE_TTL`, `MAX_JWKS_KEYS`, `REFRESH_COOLDOWN_MS` | Key lifetime, maximum keys and unknown-key refresh interval (300000 ms, 64, 3000 ms). |
| `introspectionCacheTTL`, `introspectionCacheMax`, `maxIntrospectionRequests` | `INTROSPECTION_CACHE_TTL`, `INTROSPECTION_CACHE_MAX`, `MAX_INTROSPECTION_REQUESTS` | Positive cache TTL, max entries and concurrent requests (0 ms, 256, 16). |
| `introspectionAuthMethod` | `INTROSPECTION_AUTH_METHOD` | `client_secret_basic` by default. Explicitly select `client_secret_post` if required. |
| `clientId`, `clientIdEnv` | `CLIENT_ID`, `CLIENT_ID_ENV` | Literal introspection client ID or environment variable reference. |
| `clientSecretEnv`, `clientSecretSec` | `CLIENT_SECRET_ENV`, `CLIENT_SECRET_SEC` | Environment variable name or `$sec` reference map with `repo` and `key`. |
| `metadataRoute` | `METADATA_ROUTE` | Optional internal path for the public RFC 9728 handler when the proxy rewrites paths. |
| `toolScopes`, `resourceScopes`, `promptScopes` | `TOOL_SCOPES`, `RESOURCE_SCOPES`, `PROMPT_SCOPES` | MCP-only maps of tool keys, resource URIs or prompt names to additional scopes. |

Environment booleans, integers and maps use JSON. List settings `ALGORITHMS`, `CLAIM_ALLOWLIST` and `DISCOVERED_ENDPOINT_ORIGINS` accept JSON arrays or comma/space-separated values. Environment scope lists are space separated. See the [OpenAF resource-server reference](https://github.com/OpenAF/openaf/blob/t8/docs/oauth-resource-server.md) for precise limits and profiles.

```sh
export OJOB_MCP_OAUTH_ISSUER=https://id.example.org/realms/mcp
export OJOB_MCP_OAUTH_RESOURCE=https://mcp.example.org/mcp
export OJOB_MCP_OAUTH_REQUIRED_SCOPES='mcp:read'
export OJOB_MCP_OAUTH_TOOL_SCOPES='{"deleteRecord":["mcp:write","records:delete"]}'
```

### Scope and identity rules

All requests to a protected MCP endpoint require a token, including discovery, initialization, notifications and streaming requests. The metadata route is public. HTTP 401 provides the discovery URI and the global scopes. A valid token with insufficient scopes receives HTTP 403 before any job or audit hook runs.

Operation scopes augment global scopes and require every listed permission. Use keys from `fns` in `toolScopes`. Prefixes are resolved with the same rule used by dispatch. Aliases that invoke the same configured job inherit the job's scope requirements, including configured workflow adapter jobs. For skill resources use exact `resourceScopes` URIs. The same URI policy applies to `skills/get` when it addresses the resource. `promptScopes` uses exact prompt names, where a prompt handler is available. Authenticated tool and skill listings continue to advertise configured entries, with execution authorization checked independently. Native OAuth MCP responses use `Cache-Control: no-store`. Modern MCP responses use a zero TTL and private cache scope.

```yaml
((oauth)):
  issuer: https://id.example.org/realms/mcp
  resource: https://mcp.example.org/mcp
  scopesSupported: [mcp:read]
  requiredScopes: [mcp:read]
  toolScopes:
    deleteRecord: [mcp:write, records:delete]
    updateRecord: [mcp:write]
  claimAllowlist: [department]
```

Jobs receive server-owned `args._mcpauth` with `authenticated`, `method`, `issuer`, `subject`, `principal`, `audience`, `scopes`, `expiresAt` and allowlisted `claims`. `principal` is derived from the issuer and subject and survives token rotation. Client-provided `_mcpauth` is stripped. The adapter removes the context from automatic output and omits it from audit argument snapshots. Return an explicit field through trusted job code if the client needs it.

```yaml
jobs:
- name: Current Principal
  exec: |
    args.text = "Authenticated as " + args._mcpauth.principal
```

Managed HTTP workflows work with native OAuth or with the existing external-validator principal contract. Status, update and cancellation require the task owner and the current scopes of the original tool. A missing or mismatched task owner receives the same unknown-task response. The durable workflow store keeps the principal key and workflow state. A live callback can receive the verified context associated with its initiating request, but the context is not retained across process restarts. Jobs that run after recovery should use trusted durable workflow state for their own application identity needs.

### Multiple endpoints and generic HTTP services

Set a distinct resource and audience for each service. Exact resource and metadata routes are reserved against replacement. A single issuer cannot share one audience across different resources on the same port. Put the paths published by an ingress in the resource URLs.

```yaml
include:
- oJobMCP.yaml
ojob:
  daemon: true
todo:
- (httpdStart): 17878
- (httpdMCP): 17878
  ((uri)): /mcp/read
  ((oauth)):
    issuer: https://login.example.org
    resource: https://services.example.org/mcp/read
    requiredScopes: [mcp:read]
  ((fns)): {ping: Ping}
- (httpdMCP): 17878
  ((uri)): /mcp/admin
  ((oauth)):
    issuer: https://login.example.org
    resource: https://services.example.org/mcp/admin
    requiredScopes: [mcp:admin]
  ((fns)): {ping: Ping}
- (httpdService): 17878
  ((uri)): /api
  ((oauth)):
    issuer: https://login.example.org
    resource: https://services.example.org/api
    requiredScopes: [api:read]
  ((execURI)): |
    return { status: 200, mimetype: "application/json",
      data: JSON.stringify({ subject: auth.subject }), header: {} }
jobs:
- name: Ping
  exec: |
    args.text = "PONG!"
```

In `httpdService`, use the `auth` variable in `execURI` or `execPre`. The usual route behavior includes unmatched descendants of the service path. OAuth checks run before either callback. Use an empty `execPre` to override a port-level legacy pre-handler if that service is migrating from it. The [standalone oJobHTTPd guide](httpd-oauth.md) covers configuration and a Keycloak-backed HTTP example.

### Opaque token introspection

Set the named environment variable from your platform's secret provider. The introspection response must include `active: true`, `sub`, `aud` and `exp`. If it includes an issuer, that issuer must match. A positive cache TTL trades reduced load for delayed recognition of revocation.

```yaml
((oauth)):
  issuer: https://login.example.org
  resource: https://mcp.example.org/mcp
  validation: introspection
  discovery: false
  introspectionURL: https://login.example.org/oauth2/introspect
  clientId: mcp-introspection
  clientSecretEnv: MCP_INTROSPECTION_SECRET
  requiredScopes: [mcp:read]
  introspectionCacheTTL: 0
```

## Provider examples

### Keycloak

For a deployment that also uses OAuth2 Proxy for browser sessions, see [OAuth2 Proxy and Keycloak with OpenAF MCP](mcp-oauth2-proxy.md).

Use the [development Compose fixture](../examples/oauth/keycloak/compose.yaml), [importable realm](../examples/oauth/keycloak/realm.json) and [server job](../examples/oauth/keycloak/server.yaml). All endpoints bind to loopback. The imported credentials and insecure HTTP setting are for this fixture.

```sh
docker compose -f examples/oauth/keycloak/compose.yaml up -d
ojob examples/oauth/keycloak/server.yaml
```

In another terminal, confirm metadata and use the registered service account to obtain a short-lived access token. This example uses `jq`.

```sh
curl -fsS http://127.0.0.1:17878/.well-known/oauth-protected-resource/mcp
TOKEN=$(
  curl -fsS http://127.0.0.1:18080/realms/openaf-mcp/protocol/openid-connect/token \
    --user 'openaf-machine:development-only-change-me' \
    --data 'grant_type=client_credentials' --data 'scope=mcp:read' | jq -er .access_token
)
curl -fsS http://127.0.0.1:17878/mcp \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"ping"}}'
unset TOKEN
```

For user login the realm includes a public client called `openaf-cli`, the callback `http://127.0.0.1:17879/callback`, and required S256 PKCE. Use `demo` and the demonstration password defined in the realm file. The dedicated audience mapper inserts the protected resource URL in access tokens. `mcp:read` is a default scope and `mcp:write` is optional. In production, require HTTPS and use an audience mapper or resource-indicator policy that restricts tokens to the intended API.

```javascript
var client = $mcp({
  type: "remote",
  url: "http://127.0.0.1:17878/mcp",
  auth: {
    type: "oauth2",
    clientId: "openaf-cli",
    grantType: "authorization_code",
    callback: true,
    redirectURI: "http://127.0.0.1:17879/callback",
    scope: "mcp:read",
    sendResource: false
  }
})
try {
  client.initialize()
  print(client.callTool("ping", {}))
} finally {
  client.destroy()
}
```

The example uses a registered client and a fixed audience mapper. Keycloak has dynamic registration endpoints with configurable registration policies. Enable and authorize registration separately only if your organization's policy permits it. [Keycloak registration documentation](https://www.keycloak.org/securing-apps/client-registration)

### Auth0 with RFC 9068 API tokens

Register an Auth0 API with an identifier such as `https://mcp.example.org/mcp`. Enable the RFC 9068 token profile for the API, use RS256, create `mcp:read` as an API permission, and authorize the relevant client grant. Provide the API identifier to the client as the provider's `audience` parameter where required. Confirm whether the selected MCP client supports that provider configuration before deploying.

```yaml
((oauth)):
  issuer: https://example.us.auth0.com/
  resource: https://mcp.example.org/mcp
  audience: https://mcp.example.org/mcp
  jwtProfile: rfc9068
  requiredScopes: [mcp:read]
```

Use a dedicated registered client and allow its exact callback URI for user authorization. For OpenAF, set `auth.audience` to the API identifier and configure PKCE and the callback as in the Keycloak example, with your own Auth0 client settings. Token format and discovery depend on the tenant configuration. [Auth0 audience configuration](https://support.auth0.com/center/s/article/value-of-the-audience-attribute-in-access-token-requests-and-its-significance)

### Microsoft Entra ID v2

Register a dedicated single-tenant **API** application and a separate OAuth client.
Set the API's requested access token version to 2. Expose a delegated scope such
as `mcp.read`, grant the client that delegated permission, and register its exact
redirect URI with the tenant. Place the API application's client ID (GUID) in
`audience`. The client requests the fully qualified scope
`api://<api-client-id>/mcp.read`, while the resource enforces the `scp` claim's
`mcp.read` value.

```yaml
((oauth)):
  issuer: https://login.microsoftonline.com/00001111-aaaa-2222-bbbb-3333cccc4444/v2.0
  metadataURL: https://login.microsoftonline.com/00001111-aaaa-2222-bbbb-3333cccc4444/v2.0/.well-known/openid-configuration
  resource: https://mcp.example.org/mcp
  audience: 99998888-dddd-7777-eeee-6666ffff5555
  jwtProfile: entra-v2-delegated
  requiredScopes: [mcp.read]
```

For app-only access use `jwtProfile: entra-v2-app`. Configure an application
role such as `Mcp.Invoke`, grant it to the calling service principal with admin
consent, and add the optional access-token `idtyp` claim to the API app. Require
`Mcp.Invoke` in the OAuth map. The client requests
`api://<api-client-id>/.default`, and the protected API checks `roles` and
`idtyp: app`. Use a separate resource when you need both profiles concurrently.
Pre-register the OAuth client and configure the provider's scope explicitly in
clients that allow it. The Entra profiles were validated with signed local
fixtures. Live Microsoft tenant and external-client flows remain to be tested.
[Microsoft claims validation](https://learn.microsoft.com/en-us/entra/identity-platform/claims-validation)

## Deployment

The [example Dockerfile](../examples/oauth/Dockerfile) packages the same OpenAF JAR used in validation and the server configuration. Build it from any directory with the checkout present. Use a server job configured for a real public HTTPS resource and connect a trusted TLS proxy to the published loopback port.

```sh
export OPENAF_JAR=/absolute/path/to/rebuilt/openaf.jar
export MCP_JOB=/absolute/path/to/configured-server.yaml
build_dir=$(mktemp -d)
cp examples/oauth/Dockerfile oJobHTTPd.yaml oJobMCP.yaml "$build_dir/"
cp "$OPENAF_JAR" "$build_dir/openaf.jar"
cp "$MCP_JOB" "$build_dir/server.yaml"
docker build -t openaf-mcp-oauth:local "$build_dir"
docker run --rm -p 127.0.0.1:17878:17878 openaf-mcp-oauth:local
```

For Compose, use the same image and the [production service template](../examples/oauth/compose.yaml). Supply introspection secret references through your deployment environment if applicable.

```sh
docker compose -f examples/oauth/compose.yaml up
```

For Kubernetes, use the [Deployment, Service and HTTPS Ingress](../examples/oauth/kubernetes.yaml). Replace the image reference with the image built above and provision the named TLS secret for the configured hostname. The deployment probes the public metadata route. The ingress must forward Authorization and both paths. Tune buffering and timeouts using your controller's streaming settings when SSE is enabled. Keep workflow stores and their endpoint namespaces private. The example uses one replica.

### Connecting an OAuth-aware client

Add the public Streamable HTTP MCP URL to the client. A provider and client combination must support a common client registration mechanism, redirect URI and API audience selection. Pre-register clients where dynamic registration or client metadata documents are unavailable. Configure delegated authorization and exact redirect URLs using the client's documentation. Auth0, Keycloak and other providers have different registration and consent policies.

With automatic discovery in OpenAF, use the public URL and `type: "oauth2"` with an enabled registration path at the provider. The first call can open the browser for consent.

```javascript
var mcp = $mcp({
  type: "remote",
  url: "https://mcp.example.org/mcp",
  auth: { type: "oauth2", tokenStore: { type: "sec", profile: "mcp" } }
})
try {
  mcp.initialize()
  print(mcp.listTools())
} finally {
  mcp.destroy()
}
```

The local automated fixture covers discovery, PKCE, dynamic and explicit registration, refresh, client credentials and tool execution with `$mcp()`. ChatGPT, Claude, Codex and VS Code use their own configuration and registration rules. Their interoperability needs individual verification.

See the [local authentication benchmark](mcp-oauth-benchmark.md) for measured throughput, latency, CPU, RSS and provider requests.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| HTTP 401 without a credential | Expected. Fetch the exact `resource_metadata` URL from the challenge and verify the advertised issuer. |
| HTTP 401 with a credential | Compare exact issuer, API audience, token type, `exp`, `nbf`, allowed algorithm and `kid`. Use the access token issued for this resource. |
| ID token or invalid audience | Configure the API's audience in the provider and ensure the OAuth client requests that resource. Use a distinct identifier for each logical service. |
| HTTP 403 | Request every scope in the challenge. Check the provider-issued scope claim and tool policy. A refreshed token can have different permissions. |
| HTTP 503 after rotation | Check discovery and JWKS reachability, TLS, JWKS bounds, and refresh cooldown. Publish a new `kid` before using it. |
| HTTP 503 with opaque tokens | Verify client credentials, auth method, introspection endpoint, response type, rate and timeout limits. `active: false` gives 401. |
| Metadata inaccessible | Check the ingress path and protected resource route registration. Confirm the metadata endpoint is public and the external URL matches the MCP endpoint. |
| Startup rejects OAuth | Check for legacy environment credentials, duplicate paths/audiences, incomplete OAuth settings or a runtime missing the native API. |
