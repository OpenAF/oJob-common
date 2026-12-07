# Federated search (`oJobSearch.yaml`)

`HTTP Search` / `(httpdSearch)` serves one search box over several sources:

1. **Browse sources.** Any `HTTP Browse generic` mount with `options.query.enabled: true`, such as the file browser or the S3, ECR and CodeArtifact opacks. Search runs in-process on the same oJob or, for mounts on other servers, through their `HTTP Browse API` (`action=search`).
2. **Wiki content (optional).** The mini-a `mcp-wiki*.yaml` `search` tool, called through any `$mcp` client.
3. **Continue in chat (optional).** A button that opens mini-a web in a new tab with the search pre-filled as the goal, using a signed POST. The goal is never submitted automatically.

Submit the query with Enter or **Search**. Each source fills its section as it answers.
**All sources** shows up to five matches per source. Use **Show all** to expand a
section or select a source to see its returned matches together. A partial or
failed source can be retried on its own.

On the built-in Search page, Back restores the query, source view, and scroll
position. Reload restores the search in the same tab and fetches fresh results
when the previous page is no longer in memory. Up to eight recent searches are
remembered per Search mount in the tab's session storage. The Search URL stays
free of the submitted query. Browse links use Browse's own query parameters.

## Quick start

```yaml
include:
- oJobSearch.yaml      # also includes oJobHTTPd.yaml and oJobBrowse.yaml
# - oJobS3.yaml / oJobECR.yaml / oJobCodeArtifact.yaml (from their opacks)

todo:
- (httpdStart ): 8090
  ((mapLibs  )): true
- (httpdBrowse): 8090
  ((uri     )): /files
  ((path    )): /data
  ((options )): { query: { enabled: true }, searchUri: /search }

- (httpdSearch): 8090
  ((uri      )): /search
  ((sources  )):
  - { id: files, name: Files, uri: /files }
  ((security )):
    secret        : "${SEARCH_SECRET}"          # 16+ chars; random per process when omitted
    allowedOrigins: [ "https://portal.example" ] # other sites allowed to post the search form
```

A complete example is in [`examples/search/search.yaml`](../examples/search/search.yaml), and an embeddable form in [`examples/search/embed.html`](../examples/search/embed.html).

Set `options.searchUri` on a Browse mount to show **Search all sources**, using the
unprefixed Search mount path on the same origin. On a shared host, enable
`mapLibs` so Browse can serve OpenAF's styles and logo. Set
`OAF_FLAGS='{"MD_DARKMODE":"auto"}'` to follow the browser theme, or use
`"true"` or `"false"` to pin dark or light. If the reverse proxy strips a path
prefix, set the same `HTTPD_PREFIX` or `uriPrefix` on the server for generated
asset and navigation URLs.

## Arguments

| Argument | Description |
|---|---|
| `port` | HTTP server port (default 8091). Local sources default to this port. |
| `uri` | Search route (default `/search`). |
| `title`, `placeholder`, `logo` | Page title, search box placeholder and optional logo URL. |
| `sources` | Array of browse sources (see below). |
| `wiki` | Optional wiki search map (see below). |
| `minia` | Optional continue-in-chat map (see below). |
| `security` | `{secret, tokenTTL: 900, resultsTTL: 1800, allowedOrigins: [], maxQueryLength: 256, maxConcurrent: 8, singleUse: false, trustForwarded: false}` |
| `api` | `{enabled, token, timeoutMs: 15000}` for the JSON API. It is enabled automatically when `token` or `oauth` is set. |
| `oauth` | OAuth resource server settings ([httpd-oauth.md](httpd-oauth.md)). They protect **only** `{uri}/api`. |

### Sources

| Field | Local (in-process) | Remote |
|---|---|---|
| `id`, `name` | Identifier (letters, digits, `_.-`) and label | same |
| `type` | `local` (default) | `remote` |
| `uri` | `HTTP Browse generic` route, e.g. `/s3` | — |
| `port` | Defaults to the search port | — |
| `url` | — | `HTTP Browse API` URL, e.g. `https://other/api/browse` |
| `browseUri` | — | Target browse route on the remote server |
| `linkURL` | — | Public browse URL on that server, used for result links |
| `headers`, `auth` | — | Extra request headers, or a `$rest` OAuth client map |
| `path` | Folder to start from (default the root) | same |
| `params` | Extra search params (default `recursive=1`; e.g. `wildcards: "1"`, `maxResults`) | same |
| `timeoutMs` | Per-source time budget (default 8000) | same |

Each source runs its own `fns.search`, wrapped by the provider's `validate` and `restrict`. No new indexing is done.
- **S3** walks keys under the current prefix up to `options.query.maxScanned`/`timeoutMs`. Results can be *partial*. While a background scan is still running, the page re-polls the source (up to 10 times, every 1.5 s).
- **CodeArtifact** searches only the package trees already loaded. `searchAll=1` is passed so that missing repositories are queued, which means the first searches may report *N of M repositories searched*.
- **ECR** matches repository names from its cached list. Searching tags across repositories is not supported, because it would need one DescribeImages call per repository.

Result links point to the Browse mount, keeping any `HTTPD_PREFIX`.
**View in** opens its configured folder with the same query and any configured
`recursive` and `wildcards` options.

### Wiki

```yaml
((wiki)):
  name   : Wiki
  mcp    : { type: remote, url: "http://127.0.0.1:8888/mcp" }   # any $mcp options: remote, stdio, ojob…
  tool   : search          # default
  limit  : 10
  args   : {}              # extra tool arguments (e.g. wiki: "*")
  viewURL: "https://wiki.example/view/{{path}}"   # used when a hit has a path but no sourceUrl
```

Start the wiki server with `ojob mcps/mcp-wiki-safe.yaml wikiroot=./wiki onport=8888` (in mini-a). The **safe** variant is recommended because search text comes from untrusted users: it caps results and budgets, and returns opaque references instead of paths. For links with that variant, configure `wikisourceurl` so hits carry `sourceUrl`.
- Each hit shows its title, its summary or passage, and its match label.
- `javascript:` and other non-HTTP links are dropped.
- The MCP client is kept per search mount, and reconnects after an error.

### Continue in chat (mini-a)

```yaml
((minia)):
  url   : "https://mini-a.example"     # mini-a web base URL
  secret: "${SEARCH_HANDOFF_SECRET}"   # same value as mini-a's webhandoffsecret (16+ chars)
  label : Continue in chat
  ttl   : 300                          # keep in line with mini-a's webhandoffttl
```

On the mini-a side: `mini-a-web.sh webhandoffsecret=$SEARCH_HANDOFF_SECRET webhandofforigins=https://search.example`. See mini-a's `docs/WEB-HANDOFF.md`.

The button posts `{prompt, ts, nonce, sig}` to `{url}/handoff` in a new tab, where `sig = HMAC-SHA256(secret, "mini-a-handoff|ts|nonce|prompt")`. mini-a checks the origin, the signature, the age and single use of the nonce. It then pre-fills the prompt of a fresh conversation without submitting it. The prompt never appears in a URL. The search page refreshes the signature in the background every `ttl/2` seconds.

If mini-a uses `webtoken`, the user still has to be authenticated in mini-a. The token is never forwarded.

## Routes

| Route | Method | Purpose |
|---|---|---|
| `{uri}` | GET | Search form with a server-issued token (`?q=` only pre-fills the box) |
| `{uri}` | POST | Results page: Origin check plus a valid `_st` token |
| `{uri}/@@/token` | GET | `{token, expiresIn}`. CORS allowed only for `allowedOrigins` |
| `{uri}/@@/form.js` | GET | Embeddable helper for `form[data-ojob-search]` |
| `{uri}/@@/client.js` | GET | Search page browser script |
| `{uri}/@@/start` | POST | Start in-place results with the same signed form fields as the native POST. Returns the normalized query, source descriptors, results token, and next form token. |
| `{uri}/@@/source` | POST | One source's JSON, called by the results page (`id`, `q`, `rt`) |
| `{uri}/@@/handoff` | POST | Fresh signed handoff fields for the results page |
| `{uri}/api` | GET/POST | Merged JSON results (`q`, optional `sources=a,b,wiki`) |

## Security model

Search is read-only, but a site that can post the form can make users run searches. Every POST is therefore checked in two ways:

1. **Origin check. This is what blocks cross-site posting.**
   - The `Origin` header must be the search server's own origin (from `Host`, or from `X-Forwarded-Host` when `trustForwarded: true`) or an entry in `allowedOrigins`.
   - Without `Origin`, `Sec-Fetch-Site: same-origin` or an allowed `Referer` origin is accepted.
   - `Origin: null` (sandboxed frames or `file:` pages) and requests carrying none of these headers get a 403.
2. **Time-window token.**
   - The form token has the shape `ts.nonce.HMAC-SHA256(secret, "form|ts|nonce")`, expires after `tokenTTL` seconds, and is checked in constant time.
   - With `singleUse: true`, each token can submit once, so a replayed submission shows the form again.
   - An expired token re-renders the form with the query kept and a fresh token. It does not show an error.
   - The token gives freshness and replay limits. It is **not** the CSRF barrier, because anyone can fetch one.
3. **Results token (`rt`).** The async `@@/source` and `@@/handoff` calls need an `rt` bound to `sha256(q)` (`resultsTTL`). Without it, those calls would be an open search proxy.
4. **Output.**
   - Every echoed value is escaped. Results are built in the browser with `textContent` only, and links are limited to `http(s):` or same-site paths.
   - Pages send `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` and `Content-Security-Policy: frame-ancestors 'self' <allowedOrigins>`.
5. **Limits.**
   - `maxQueryLength`; control characters are rejected.
   - `maxConcurrent` source searches run at once per search mount.
   - A slot stays taken until the provider's search really ends, even after the page has stopped waiting for it. This bounds background scans.
   - Callers wait up to 2 s for a slot, then get a 503 with `Retry-After: 2`. The results page retries automatically.
6. **API.** Use a bearer token through `oauth`, or the `x-openaf-search-token` header matching `api.token` (stored only as a SHA-256 hash). There is no API without one of them.

Native POST forms, including the embed helper, still get a `no-store` results
document. A browser may ask to resubmit that document on Back. Open the built-in
Search page with a GET to use the in-place flow and its tab history.

Set a fixed `security.secret` when running several replicas behind a load balancer, so that tokens issued by one replica verify on the others. Note that `singleUse` nonces are tracked per process.

## Embedding the search box in other pages

The form must `POST` to `{uri}` with fields `q` and `_st`, optionally plus `sources`.

### (a) Same site: pages served by the same host

```html
<form data-ojob-search action="/search">
  <input type="search" name="q" required>
  <button>Search</button>
</form>
<script src="/search/@@/form.js" defer></script>
```

`form.js` adds the hidden `_st` field. When the form is submitted, it fetches a fresh token from `@@/token` and then submits. A page left open for hours therefore never posts an expired token.

### (b) Another site in `allowedOrigins` (e.g. a static portal)

```html
<form data-ojob-search action="https://search.example/search">
  <input type="search" name="q" required>
  <button>Search</button>
</form>
<script src="https://search.example/search/@@/form.js" defer></script>
```

The token request is a CORS `fetch` that is allowed only for listed origins. The browser sends `Origin: https://portal.example` with the POST, and that origin is checked against the same list. To run the request without `form.js`:

```js
const { token } = await (await fetch("https://search.example/search/@@/token")).json()
form.querySelector("input[name=_st]").value = token
form.submit()
```

### (c) Server-rendered page (no JavaScript)

When the page is rendered by a server, that server can mint the token itself.
- **Same secret:** if it shares the secret, it computes the token directly. In OpenAF this is `require("ojob-search.js").issueToken(secret, "form")`.
- **Server-to-server fetch:** otherwise it fetches a token from `@@/token`.

Write the token into `<input type="hidden" name="_st">`. Keep `tokenTTL` above the time a user may leave the page open.

### (d) JSON API

```bash
curl -H "x-openaf-search-token: $SEARCH_API_TOKEN" "https://search.example/search/api?q=report&sources=files,wiki"
curl -H "Authorization: Bearer $ACCESS_TOKEN"      "https://search.example/search/api?q=report"   # with oauth
```

The response is `{query, sources:[{id, name, status, rows:[{label, href, dir, meta}], info, browseHref}], wiki}`. `status` is one of `ok`, `timeout`, `error`, `unsupported` or `unavailable`.

## Not included (possible later additions)

- Searching ECR tags across repositories, which needs one DescribeImages call per repository.
- Wiring the AWS `packagePrefix` filter into `CODEARTIFACT_ListPackages`, for fast package-prefix lookups.
- LLM summaries on the results page. "Continue in chat" covers this.
- A shared index or crawler. Each provider's search and cache are used as they are.
- Sharing `singleUse` nonces across replicas, through an OpenAF channel.

## Tests

```bash
oaf -f .github/tests/search-federated.js     # tokens, origins, rendering/escaping, sources, wiki, handoff, API, concurrency
oaf -f .github/tests/search-providers.js     # real S3/ECR/CodeArtifact providers with fake clients (BROWSE_OPACKS=../openaf-opacks)
OPENAF_JAR=/path/to/openaf.jar python3 .github/tests/search-oauth.py   # OAuth on {uri}/api with a local issuer
node .github/tests/search-ui.cjs            # history, themes, and Browse behind a local proxy, using Chrome
```
