# OAuth2 Proxy and Keycloak with OpenAF MCP

Use one Keycloak realm for both browser sign-in and MCP access. OAuth2 Proxy manages browser sessions on `apps.example.org`. NGINX forwards `mcp.example.org/mcp` and its public metadata path directly to OpenAF. MCP clients receive OpenAF's bearer challenge and use Keycloak to obtain their own access tokens.

| Public URL | Upstream | Authentication |
| --- | --- | --- |
| `https://apps.example.org/` | OAuth2 Proxy on `127.0.0.1:4180`, then the browser app on `127.0.0.1:8081` | Keycloak OIDC browser session |
| `https://apps.example.org/oauth2/callback` | OAuth2 Proxy | Browser authorization-code callback |
| `https://mcp.example.org/mcp` | OpenAF on `127.0.0.1:17878` | Keycloak access token in the original `Authorization` header |
| `https://mcp.example.org/.well-known/oauth-protected-resource/mcp` | OpenAF | Public RFC 9728 metadata |

## Configure Keycloak

1. Set the public Keycloak hostname to `https://sso.example.org`. Use the realm's exact issuer, `https://sso.example.org/realms/openaf-mcp`, in OpenAF and OAuth2 Proxy. Keep discovery and JWKS reachable over verified TLS. [Keycloak hostname settings](https://www.keycloak.org/server/hostname)
2. Create an OpenID Connect client called `openaf-browser-proxy`. Enable **Client authentication** and **Standard flow**, set PKCE to **S256**, and register `https://apps.example.org/oauth2/callback` as its exact redirect URI. Attach the Keycloak `profile` and `email` client scopes. OAuth2 Proxy uses the client secret and requires a verified email address in its configured domain. If adapting the minimal MCP realm import, add these browser scopes and the `email` and `email_verified` claim mappers to the realm. [OAuth2 Proxy's Keycloak setup](https://oauth2-proxy.github.io/oauth2-proxy/configuration/providers/keycloak_oidc/)
3. Give MCP clients separate registrations appropriate to their flows. For interactive public clients, use Authorization Code with S256 PKCE and register each client's exact callback URI. For machine validation, use a confidential service-account client. Add the audience `https://mcp.example.org/mcp` to **access tokens** for these MCP clients with a Keycloak audience mapper. Enable the required scopes, such as `mcp:read` and `mcp:write`, for those registrations. Scope the mapper to the MCP clients so the browser proxy's tokens do not gain this API audience. Use the [Keycloak test realm](../examples/oauth/keycloak/realm.json) as a reference for the mapper and scopes.

## Deploy OpenAF, OAuth2 Proxy and NGINX

Start with the [Keycloak OpenAF job](../examples/oauth/keycloak/server.yaml). Keep the HTTP listener on loopback when NGINX runs on the same host. Replace its development OAuth map with the following production settings.

```yaml
((oauth)):
  issuer: https://sso.example.org/realms/openaf-mcp
  resource: https://mcp.example.org/mcp
  jwtProfile: keycloak
  scopesSupported: [mcp:read]
  requiredScopes: [mcp:read]
  toolScopes:
    update: [mcp:write]
```

Set `toolScopes` for the tools in your job's `fns` map. The example uses the public resource URL as the expected token audience.

Copy [oauth2-proxy.cfg](../examples/oauth/oauth2-proxy/oauth2-proxy.cfg) and adjust the Keycloak issuer, app host, email domain, and private upstream. Supply the Keycloak client secret in the configured file without a trailing newline. Supply a separate cookie key as a raw 32-byte file from your secret manager. Grant the OAuth2 Proxy service account read access to both files. Validate and start OAuth2 Proxy with its installed binary. [OAuth2 Proxy configuration and validation](https://oauth2-proxy.github.io/oauth2-proxy/configuration/overview/#configuration-validation)

```sh
oauth2-proxy --config /etc/oauth2-proxy.cfg --config-test
oauth2-proxy --config /etc/oauth2-proxy.cfg
```

Include the [NGINX configuration](../examples/oauth/oauth2-proxy/nginx.conf) inside the NGINX `http` block. Supply a TLS certificate that covers both hostnames, or configure a separate certificate in each server block. The example assumes NGINX, OAuth2 Proxy and both upstreams are on the same host. In containers or Kubernetes, replace loopback upstreams with private service addresses and set `trusted_proxy_ips` to the actual addresses of the trusted ingress peers. [NGINX reverse proxy settings](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)

Both MCP locations must bypass any ingress-wide browser authentication or error redirects. Forward the original Authorization header to the MCP route, leave metadata public, and preserve the upstream status and `WWW-Authenticate` header. OAuth2 Proxy's `pass_authorization_header` forwards an OIDC ID token and `pass_access_token` adds a session token in `X-Forwarded-Access-Token`. Leave these off for this deployment. A browser cookie and proxy identity headers do not satisfy OpenAF's bearer check. [OAuth2 Proxy header options](https://oauth2-proxy.github.io/oauth2-proxy/configuration/overview/#header-options)

For a topology that sends every request through OAuth2 Proxy, use exact `skip_auth_routes` matches for the MCP resource and its public metadata path, route them exclusively to the native OAuth-protected OpenAF listener, and verify that the original Authorization header survives. Apply the checks below through the public host. `api_routes` and `skip_jwt_bearer_tokens` govern OAuth2 Proxy's own authentication and do not supply OpenAF's RFC 9728 challenge. [OAuth2 Proxy path and bearer settings](https://oauth2-proxy.github.io/oauth2-proxy/configuration/overview/#proxy-options)

For a generic REST or HTTP API on a separate hostname, use the same split and [configure native OAuth on `httpdService`](httpd-oauth.md).

## Verify the public deployment

The local integration check used Keycloak 26.8.2, OAuth2 Proxy 7.15.6, NGINX and OpenAF 20261205. It exercised browser sign-in, public MCP metadata, bearer challenges, and scope enforcement.

```sh
curl -fsS https://mcp.example.org/.well-known/oauth-protected-resource/mcp
curl -si https://mcp.example.org/mcp
curl -si -H 'Authorization: Bearer invalid' https://mcp.example.org/mcp
```

The metadata must return HTTP 200 with the public resource URL and Keycloak issuer. The next requests must return HTTP 401 with OpenAF's `Bearer resource_metadata` challenge. The invalid token response must also contain `error="invalid_token"`. A 302 to `/oauth2/start` on an MCP or metadata request indicates that the browser authentication gate is intercepting the request.

With a Keycloak access token for the MCP audience in `TOKEN`, call `ping` and `update` through the public host. A token with only `mcp:read` should succeed for `ping` and receive HTTP 403 with `insufficient_scope` for `update`. A token with both scopes should succeed for both. [Keycloak token acquisition example](mcp-oauth.md#keycloak)

```sh
for tool in ping update; do
  curl -si https://mcp.example.org/mcp \
    -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
    --data "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"$tool\"}}"
done
unset TOKEN
```

Finally, open `https://apps.example.org/` in a browser and complete the Keycloak sign-in. The application session belongs to that browser host. OpenAF still requires a valid MCP access token for each protected request.
