"""Native OAuth HTTP/MCP integration. Run with OPENAF_JAR=/path/to/openaf.jar."""

import base64
import contextlib
import hashlib
import http.client
import http.server
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import threading
import time
import urllib.parse

ROOT = Path(__file__).resolve().parents[2]
JAVA = ["java", "--enable-native-access=ALL-UNNAMED", "-jar", str(Path(os.environ["OPENAF_JAR"]).resolve())]
VERSION = "2026-07-28"
VERSION_KEY = "io.modelcontextprotocol/protocolVersion"
CAPABILITIES_KEY = "io.modelcontextprotocol/clientCapabilities"
TASKS = "io.modelcontextprotocol/tasks"


def b64(value):
    return base64.urlsafe_b64encode(value).decode().rstrip("=")


class SigningKey:
    def __init__(self, path, kid):
        self.path, self.kid = path, kid
        subprocess.run(["openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048",
                        "-out", path], check=True, capture_output=True)
        modulus = subprocess.check_output(["openssl", "rsa", "-in", path, "-noout", "-modulus"])
        self.jwk = {"kty": "RSA", "kid": kid, "n": b64(bytes.fromhex(modulus.decode().split("=")[1])),
                    "e": "AQAB", "use": "sig", "alg": "RS256"}

    def token(self, issuer, resource, scope="mcp:read", sub="fixture-owner", **extra):
        now = int(time.time())
        payload = {"iss": issuer, "aud": resource, "sub": sub, "client_id": "fixture",
                   "iat": now, "exp": now + 600, "jti": os.urandom(8).hex(), "scope": scope, "team": "ops"}
        payload.update(extra)
        head = {"alg": "RS256", "typ": "at+jwt", "kid": self.kid}
        signing_input = ".".join(b64(json.dumps(v, separators=(",", ":")).encode()) for v in (head, payload))
        sig = subprocess.check_output(["openssl", "dgst", "-sha256", "-sign", self.path], input=signing_input.encode())
        return signing_input + "." + b64(sig)


class Provider(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    disable_nagle_algorithm = True

    def log_message(self, *_):
        pass

    def send(self, status, body=None, headers=None):
        data = json.dumps(body).encode() if body is not None else b""
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        path = urllib.parse.urlsplit(self.path)
        if path.path == "/.well-known/oauth-authorization-server/realm":
            self.server.metadata_requests += 1
            self.send(200, {
                "issuer": self.server.issuer, "jwks_uri": self.server.origin + "/jwks",
                "authorization_endpoint": self.server.origin + "/authorize",
                "token_endpoint": self.server.origin + "/token",
                "registration_endpoint": self.server.origin + "/register",
                "introspection_endpoint": self.server.origin + "/introspect",
                "response_types_supported": ["code"], "code_challenge_methods_supported": ["S256"],
                "token_endpoint_auth_methods_supported": ["none", "client_secret_basic", "client_secret_post"],
                "grant_types_supported": ["authorization_code", "refresh_token", "client_credentials"]
            })
        elif path.path == "/jwks":
            self.server.jwks_requests += 1
            self.send(200, {"keys": [self.server.key.jwk]})
        elif path.path == "/authorize":
            query = dict(urllib.parse.parse_qsl(path.query))
            assert query["code_challenge_method"] == "S256", query
            assert query["resource"] == self.server.resource, query
            assert query["scope"] == "mcp:read", query
            proposed = self.server.registrations.get(query["client_id"])
            if proposed is not None:
                assert query["redirect_uri"] in proposed["redirect_uris"], query
            code = os.urandom(8).hex()
            self.server.codes[code] = query
            response = urllib.parse.urlencode({"state": query["state"], "code": code, "iss": self.server.issuer})
            self.send(302, headers={"Location": query["redirect_uri"] + "?" + response})
        elif path.path == "/legacy":
            self.server.legacy_requests += 1
            self.send(200 if self.headers.get("Authorization") == "Bearer legacy-external" else 401)
        else:
            self.send(404)

    def do_POST(self):
        data = self.rfile.read(int(self.headers["Content-Length"])).decode()
        if self.path == "/register":
            form = json.loads(data)
            client = f"registered-{len(self.server.registrations)}"
            self.server.registrations[client] = form
            self.send(201, {"client_id": client, **form})
        elif self.path == "/token":
            form = dict(urllib.parse.parse_qsl(data))
            grant = form["grant_type"]
            assert form["resource"] == self.server.resource, form
            if grant == "authorization_code":
                code = self.server.codes.pop(form["code"])
                assert code["code_challenge"] == b64(hashlib.sha256(form["code_verifier"].encode()).digest())
                assert form["client_id"] == code["client_id"]
                assert form["redirect_uri"] == code["redirect_uri"]
            elif grant == "refresh_token":
                assert form["refresh_token"] == "fixture-renewal"
            elif grant == "client_credentials":
                assert form["client_id"] == "service-client" and form["client_secret"] == "fixture-client-secret"
            else:
                raise AssertionError(grant)
            self.server.grants.append(grant)
            token = self.server.key.token(self.server.issuer, self.server.resource)
            self.send(200, {"access_token": token, "token_type": "Bearer", "expires_in": 600,
                            "refresh_token": "fixture-renewal"})
        elif self.path == "/introspect":
            self.server.introspection_requests += 1
            form = dict(urllib.parse.parse_qsl(data))
            assert self.headers["Authorization"] == "Basic " + base64.b64encode(b"fixture:fixture-secret").decode()
            self.send(200, {"active": form.get("token") == "valid-opaque", "aud": self.server.opaque,
                            "sub": "opaque-sub", "exp": int(time.time()) + 600, "scope": "mcp:read"})
        else:
            self.send(404)


def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def request(port_number, path, method="GET", token=None, body=None, headers=None):
    connection = http.client.HTTPConnection("127.0.0.1", port_number, timeout=8)
    try:
        combined = {"Accept": "application/json, text/event-stream", **(headers or {})}
        if token is not None:
            combined["Authorization"] = "Bearer " + token
        if body is not None:
            combined["Content-Type"] = "application/json"
            body = json.dumps(body)
        connection.request(method, path, body=body, headers=combined)
        response = connection.getresponse()
        return response.status, {key.lower(): value for key, value in response.getheaders()}, response.read().decode()
    finally:
        connection.close()


def duplicate_authorization(number, path, token):
    connection = http.client.HTTPConnection("127.0.0.1", number, timeout=8)
    try:
        connection.putrequest("GET", path)
        connection.putheader("Authorization", "Bearer invalid")
        connection.putheader("Authorization", "Bearer " + token)
        connection.endheaders()
        return connection.getresponse().status
    finally:
        connection.close()


def rpc(number, path, method, token=None, params=None, modern=False):
    params = {} if params is None else params
    headers = {}
    if modern:
        headers = {"MCP-Protocol-Version": VERSION, "Mcp-Method": method}
        key = {"tools/call": "name", "prompts/get": "name", "resources/read": "uri"}.get(method)
        if method.startswith("tasks/"):
            key = "taskId"
        if key and key in params:
            headers["Mcp-Name"] = params[key]
        params = {**params, "_meta": {VERSION_KEY: VERSION, CAPABILITIES_KEY: {"extensions": {TASKS: {}}}}}
    return request(number, path, "POST", token, {"id": 1, "jsonrpc": "2.0", "method": method, "params": params}, headers)


def result(response):
    status, _, text = response
    assert status == 200, response
    if text.startswith("event:"):
        text = next(line[6:] for line in text.splitlines() if line.startswith("data: "))
    return json.loads(text)


def wait_ready(process, filename, count):
    deadline = time.monotonic() + 22
    while time.monotonic() < deadline:
        if filename.read_text().count("READY [") >= count:
            return
        if process.poll() is not None:
            break
        time.sleep(.1)
    raise AssertionError(filename.read_text())


@contextlib.contextmanager
def serve(config, tmp, count, env):
    config_file, log_file = tmp / "mcp-oauth.yaml", tmp / "mcp-oauth.log"
    config_file.write_text(json.dumps(config))
    with log_file.open("w+") as log:
        process = subprocess.Popen(JAVA + ["--ojob", "-e", str(config_file)], cwd=ROOT, env=env,
                                   stdout=log, stderr=subprocess.STDOUT)
        try:
            wait_ready(process, log_file, count)
            yield process, log_file
        except Exception:
            print(log_file.read_text())
            raise
        finally:
            process.terminate()
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def tool_text(response):
    return result(response)["result"]["content"][0]["text"]


def check_openaf_client(provider, tmp, public_resource):
    runner = tmp / "client.js"
    runner.write_text(
        """
        try {
          var config = { type: "remote", url: """ + json.dumps(public_resource) + """,
            auth: { type: "oauth2", disableOpenBrowser: true,
              onAuthorizationURL: url => $rest().get(url) } }
          var check = client => {
            try {
              if (!client.authenticate().authenticated) throw new Error("OAuth authentication failed")
              client.initialize()
              var tools = client.listTools()
              if (JSON.stringify(tools).indexOf("prefix_ping") < 0) throw new Error("Missing OAuth tools")
              var answer = client.callTool("prefix_ping", { _mcpauth: {subject: "injected"} })
              if (JSON.stringify(answer).indexOf("fixture-owner") < 0) throw new Error("Unexpected OAuth result: " + JSON.stringify(answer))
            } finally { client.destroy() }
          }
          check($mcp(config))
          config.auth.clientId = "pre-registered"
          config.auth.grantType = "authorization_code"
          config.auth.callback = true
          config.auth.redirectURI = "http://127.0.0.1:" + findRandomOpenPort() + "/"
          config.auth.scope = "mcp:read"
          config.auth.refreshWindowMs = 7200000
          config.auth.tokenStore = { repo: "fixture-oauth", file: """ + json.dumps(str(tmp / "client-tokens.yaml")) + """,
            mainSecret: "local-main", lockSecret: "local-lock" }
          check($mcp(config))
          check($mcp(config))
          config.auth.grantType = "client_credentials"
          config.auth.clientId = "service-client"
          config.auth.clientSecret = "fixture-client-secret"
          config.auth.tokenEndpointAuthMethod = "client_secret_post"
          delete config.auth.tokenStore
          config.auth.refreshWindowMs = 0
          check($mcp(config))
          print("OAuth MCP client passed")
        } catch (e) { printErr(String(e)); exit(1) }
        """
    )
    client = subprocess.run(JAVA + ["-f", str(runner)], cwd=ROOT, capture_output=True, text=True, timeout=35)
    assert client.returncode == 0 and "OAuth MCP client passed" in client.stdout, client.stdout + client.stderr
    assert len(provider.registrations) == 1, provider.registrations
    assert provider.grants.count("authorization_code") == 2, provider.grants
    assert "refresh_token" in provider.grants and "client_credentials" in provider.grants, provider.grants


def checks(tmp, provider):
    number = port()
    origin = f"http://127.0.0.1:{number}"
    endpoint, stream, opaque, rest = "/nested/mcp", "/stream", "/opaque", "/api"
    resource = provider.resource = origin + endpoint
    provider.opaque = origin + opaque
    public_stream = "https://mcp.example.test/reverse/proxy/stream"
    public_api = "https://api.example.test/api"
    core = {"issuer": provider.issuer, "allowLoopbackHTTP": True, "requiredScopes": ["mcp:read"]}
    skill_uri = "skill://fixture/SKILL.md"
    oauth = {**core, "resource": resource, "scopesSupported": ["mcp:read", "mcp:write"],
             "claimAllowlist": ["team"], "toolScopes": {"mutate": ["mcp:write"], "work": ["mcp:write"]},
             "resourceScopes": {skill_uri: ["mcp:write"]}, "refreshCooldownMs": 150, "jwksCacheTTL": 10000}

    def mcp(path, **args):
        return {"(httpdMCP)": number, "((uri))": path, "((fns))": {"ping": "Ping"}, **{f"(({k}))": v for k, v in args.items()}}

    job = {
        "include": ["oJobMCP.yaml"], "ojob": {"daemon": True, "sequential": True},
        "todo": [
            {"(httpdStart)": number, "((host))": "127.0.0.1"},
            mcp(endpoint, oauth=oauth, modern=True, toolPrefix="prefix_", taskStore=str(tmp / "tasks.db"),
                fns={"ping": "Ping", "mutate": "Mutate", "alias": "Mutate", "work": "Workflow"},
                workflows={"work": {"mode": "managed"}},
                skills=[{"name":"fixture", "files":{"SKILL.md":"---\nname: fixture\ndescription: Resource test\n---\nProtected content.\n"}}]),
            mcp(stream, oauth={**core, "resource": public_stream, "toolScopes": {"ping": ["mcp:write"]}}, usestream=True),
            mcp(opaque, oauth={**core, "resource": provider.opaque, "validation": "introspection", "clientId": "fixture",
                               "clientSecretEnv": "OJOB_FIXTURE_CLIENT_SECRET"}),
            {"(httpdService)": number, "((uri))": rest, "((oauth))": {**core, "resource": public_api},
             "((execURI))": 'return { status: 200, mimetype: "application/json", header: {}, '
                            'data: JSON.stringify({ subject: auth.subject, authorization: request.header.authorization }) }'},
        ],
        "jobs": [
            {"name": "Ping", "exec": 'args.text = JSON.stringify({subject: args._mcpauth.subject, '
                                       'principal: args._mcpauth.principal, department: args._mcpauth.claims.team, '
                                       'authorization: args._httprequest.header.authorization})'},
            {"name": "Mutate", "exec": f'io.writeFileString({json.dumps(str(tmp / "effect"))}, "called"); args.text = "done"'},
            {"name": "Workflow", "exec": 'args.text = args._mcpauth.subject'},
        ]
    }
    env = {**os.environ, "OJOB_FIXTURE_CLIENT_SECRET": "fixture-secret", "OJOB_MCP_OAUTH_TIMEOUT_MS": "2000"}
    with serve(job, tmp, 4, env) as (_, log):
        missing = request(number, endpoint)
        assert missing[0] == 401 and f'resource_metadata="{origin}/.well-known/oauth-protected-resource{endpoint}"' in missing[1]["www-authenticate"], missing
        for method in ["GET", "POST", "DELETE", "OPTIONS"]:
            assert request(number, endpoint, method)[0] == 401, method
        metadata = request(number, "/.well-known/oauth-protected-resource" + endpoint, headers={"X-Forwarded-Host": "attacker.invalid"})
        assert metadata[0] == 200 and json.loads(metadata[2]) == {
            "resource": resource, "authorization_servers": [provider.issuer], "bearer_methods_supported": ["header"],
            "scopes_supported": ["mcp:read", "mcp:write"]
        }, metadata
        proxy_metadata = request(number, "/.well-known/oauth-protected-resource/reverse/proxy/stream")
        assert proxy_metadata[0] == 200 and json.loads(proxy_metadata[2])["resource"] == public_stream, proxy_metadata
        assert request(number, endpoint + "?access_token=example")[0] == 400
        assert request(number, endpoint, headers={"Authorization": "Bearer invalid, Bearer duplicate"})[0] == 400
        invalid = request(number, endpoint, token="invalid")
        assert invalid[0] == 401 and 'error="invalid_token"' in invalid[1]["www-authenticate"], invalid

        token = provider.key.token(provider.issuer, resource)
        assert duplicate_authorization(number, endpoint, token) == 400
        assert "serverInfo" in result(rpc(number, endpoint, "initialize", token))["result"]
        answer = json.loads(tool_text(rpc(number, endpoint, "tools/call", token, {"name": "prefix_ping",
                               "arguments": {"_mcpauth": {"subject": "client-supplied"}}})))
        assert answer["subject"] == "fixture-owner" and answer["department"] == "ops", answer
        assert "authorization" not in answer and answer["principal"].startswith("oauth2:")
        assert "serverInfo" in result(rpc(number, endpoint, "server/discover", token, modern=True))["result"]
        assert result(rpc(number, endpoint, "skills/list", token, modern=True))["result"]["skills"][0]["uri"] == skill_uri
        assert rpc(number, endpoint, "resources/read", token, {"uri": skill_uri}, True)[0] == 403
        assert rpc(number, endpoint, "skills/get", token, {"uri": skill_uri}, True)[0] == 403
        assert rpc(number, endpoint, "prompts/list")[0] == 401
        assert result(rpc(number, endpoint, "prompts/list", token))["result"] == {}
        denied = rpc(number, endpoint, "tools/call", token, {"name": "prefix_alias"}, modern=True)
        assert denied[0] == 403 and 'scope="mcp:read mcp:write"' in denied[1]["www-authenticate"], denied
        assert not (tmp / "effect").exists()
        assert request(number, stream, token=token)[0] == 401
        stream_token = provider.key.token(provider.issuer, public_stream, "mcp:read mcp:write")
        stream_reply = rpc(number, stream, "tools/call", stream_token, {"name": "ping"})
        assert stream_reply[1]["content-type"].startswith("text/event-stream"), stream_reply
        assert stream_reply[1]["cache-control"] == "no-store", stream_reply
        assert json.loads(tool_text(stream_reply))["subject"] == "fixture-owner"
        denied_stream = rpc(number, stream, "tools/call", provider.key.token(provider.issuer, public_stream), {"name": "ping"})
        assert denied_stream[0] == 403 and "text/event-stream" not in denied_stream[1]["content-type"], denied_stream
        assert result(rpc(number, opaque, "initialize", "valid-opaque"))["result"]["serverInfo"]
        assert rpc(number, opaque, "initialize", "inactive-opaque")[0] == 401
        assert request(number, rest)[0] == 401
        api = request(number, rest, token=provider.key.token(provider.issuer, public_api))
        assert api[0] == 200 and json.loads(api[2]) == {"subject": "fixture-owner"}, api

        write = provider.key.token(provider.issuer, resource, "mcp:read mcp:write")
        assert tool_text(rpc(number, endpoint, "tools/call", write, {"name": "prefix_mutate"})) == "done"
        assert (tmp / "effect").exists()
        assert "Protected content." in result(rpc(number, endpoint, "resources/read", write, {"uri": skill_uri}, True))["result"]["contents"][0]["text"]
        task = result(rpc(number, endpoint, "tools/call", write, {"name": "prefix_work"}, True))["result"]["taskId"]
        assert rpc(number, endpoint, "tasks/get", token, {"taskId": task}, True)[0] == 403
        assert rpc(number, endpoint, "tasks/cancel", token, {"taskId": task}, True)[0] == 403
        assert rpc(number, endpoint, "tasks/update", token, {"taskId": task}, True)[0] == 403
        other = provider.key.token(provider.issuer, resource, "mcp:read mcp:write", sub="different")
        assert result(rpc(number, endpoint, "tasks/get", other, {"taskId": task}, True))["error"]["code"] == -32602
        time.sleep(.2)
        provider.key = SigningKey(tmp / "rotated.pem", "rotated")
        renewed = provider.key.token(provider.issuer, resource, "mcp:read mcp:write")
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            status = result(rpc(number, endpoint, "tasks/get", renewed, {"taskId": task}, True))["result"]
            if status["status"] == "completed":
                assert status["result"]["content"][0]["text"] == "fixture-owner", status
                break
            assert status["status"] == "working", status
            time.sleep(.1)
        else:
            raise AssertionError(status)
        assert request(number, endpoint, token=write)[0] == 401
        check_openaf_client(provider, tmp, resource)
        assert token not in log.read_text() and "client-supplied" not in log.read_text(), log.read_text()


def check_startup_rejection(tmp, issuer):
    number = port()
    origin = f"http://127.0.0.1:{number}"
    oauth = {"issuer": issuer, "resource": origin + "/secure", "allowLoopbackHTTP": True}

    def mcp(path, config, **more):
        return {"(httpdMCP)": number, "((uri))": path, "((oauth))": config, **{f"(({k}))": v for k, v in more.items()}}

    job = {
        "include": ["oJobMCP.yaml"], "ojob": {"daemon": True, "sequential": True},
        "todo": [
            {"(httpdStart)": number, "((host))": "127.0.0.1"},
            mcp("/secure", oauth),
            mcp("/bad-metadata", {**oauth, "resource": origin + "/separate",
                                  "metadataRoute": "/.well-known/oauth-protected-resource/secure"}),
            mcp("/bad-audience", {**oauth, "resource": origin + "/another", "audience": oauth["resource"]}),
            mcp("/bad-mixed", {**oauth, "resource": origin + "/mixed"}, authtoken="legacy"),
            mcp("/bad-missing", {"issuer": issuer, "allowLoopbackHTTP": True}),
            mcp("/bad-null", None),
            {"(httpdService)": number, "((uri))": "/ready", "((execURI))": 'return "ok";'}
        ]
    }
    with serve(job, tmp, 2, os.environ.copy()) as (_, log):
        assert request(number, "/ready")[0] == 200
        protected = request(number, "/secure")
        assert protected[0] == 401 and "resource_metadata" in protected[1]["www-authenticate"]
        for path in ("/bad-metadata", "/bad-audience", "/bad-mixed", "/bad-missing", "/bad-null"):
            assert rpc(number, path, "initialize")[0] in (401, 404), (path, log.read_text())
        for error in ("reservation conflict", "must use different audiences", "cannot be combined",
                      "resource server option: resource", "must be a configuration map"):
            assert error in log.read_text(), (error, log.read_text())


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ojob-mcp-oauth-") as directory:
        tmp = Path(directory)
        with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Provider) as provider:
            provider.origin = f"http://127.0.0.1:{provider.server_port}"
            provider.issuer, provider.jwks_requests = provider.origin + "/realm", 0
            provider.registrations, provider.codes, provider.grants = {}, {}, []
            provider.legacy_requests = provider.introspection_requests = provider.metadata_requests = 0
            provider.key = SigningKey(tmp / "initial.pem", "initial")
            thread = threading.Thread(target=provider.serve_forever, daemon=True)
            thread.start()
            try:
                checks(tmp, provider)
                startup = tmp / "startup"
                startup.mkdir()
                check_startup_rejection(startup, provider.issuer)
            finally:
                provider.shutdown()
                thread.join()
    print("Native OAuth MCP and HTTP service integration passed")
