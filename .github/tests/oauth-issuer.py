"""Smoke-test OAuth over separate OpenAF processes and an independent curl client."""
import base64
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.request


def loopback_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_http(url, process, ok_codes=(200,)):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError("OpenAF fixture exited before readiness")
        try:
            with urllib.request.urlopen(url, timeout=1) as response:
                if response.status in ok_codes:
                    return
        except urllib.error.HTTPError as error:
            if error.code in ok_codes:
                return
        except OSError:
            pass
        time.sleep(0.1)
    raise RuntimeError("OpenAF fixture readiness timed out")


def main():
    jar = Path(os.environ["OPENAF_JAR"]).resolve()
    common = Path(__file__).resolve().parents[2]
    issuer_port = loopback_port()
    resource_port = loopback_port()
    while resource_port == issuer_port:
        resource_port = loopback_port()
    issuer = f"http://127.0.0.1:{issuer_port}"
    resource = f"http://127.0.0.1:{resource_port}/reports"
    env = dict(os.environ, OPENAF_OAUTH_SMOKE_CLIENT=secrets.token_urlsafe(),
               OPENAF_OAUTH_SMOKE_VERIFIER=secrets.token_urlsafe())
    java = ["java", "-jar", str(jar)]

    # Provision independent clients, granting introspection only to the API.
    options = {
        "issuer": issuer, "allowLoopbackHTTP": True, "resources": {resource: {"scopes": ["read"]}},
        "clients": {
            "machine": {"clientSecretEnv": "OPENAF_OAUTH_SMOKE_CLIENT", "resources": {resource: ["read"]}},
            "verifier": {"clientSecretEnv": "OPENAF_OAUTH_SMOKE_VERIFIER", "resources": {resource: []}, "introspection": True},
        },
    }
    job = {
        "include": [str(common / "oJobOAuth.yaml")], "ojob": {"daemon": True},
        "todo": [{"(oauthServerStart)": issuer_port, "((oauth))": options}],
    }
    rs_options = {
        "issuer": issuer, "resource": resource, "allowLoopbackHTTP": True, "validation": "introspection",
        "introspectionURL": issuer + "/introspect", "clientId": "verifier",
        "clientSecretEnv": "OPENAF_OAUTH_SMOKE_VERIFIER", "requiredScopes": ["read"],
    }
    service = """
ow.loadServer()
var httpd = ow.server.httpd
var listener = httpd.start(PORT, "127.0.0.1", __, __, __, __, 30000, "java")
var oauth = httpd.oauthResourceServer(CONFIG)
httpd.route(listener, {
  "/ready": () => httpd.reply("ready", 200, "text/plain"),
  "/reports": oauth.wrap((req, server, auth) =>
    httpd.reply({ subject: auth.subject, scopes: auth.scopes }, 200, "application/json"))
})
addOnOpenAFShutdown(oauth.close)
ow.server.daemon()
""".replace("PORT", str(resource_port)).replace("CONFIG", json.dumps(rs_options))

    with tempfile.TemporaryDirectory(prefix="openaf-oauth-") as directory:
        root = Path(directory)
        (root / "issuer.yaml").write_text(json.dumps(job), encoding="utf-8")
        (root / "resource.js").write_text(service, encoding="utf-8")
        processes = []
        with (root / "servers.log").open("w+", encoding="utf-8") as logs:
            try:
                processes.append(subprocess.Popen(java + ["--ojob", "-e", "issuer.yaml"], cwd=root,
                                                   env=env, stdout=logs, stderr=logs))
                wait_http(issuer + "/.well-known/oauth-authorization-server", processes[0])
                processes.append(subprocess.Popen(java + ["-f", "resource.js"], cwd=root,
                                                   env=env, stdout=logs, stderr=logs))
                wait_http(f"http://127.0.0.1:{resource_port}/ready", processes[1])
                # Keep the synthetic password and token out of command-line arguments and output.
                basic = base64.b64encode(("machine:" + env["OPENAF_OAUTH_SMOKE_CLIENT"]).encode()).decode()
                issued = json.loads(subprocess.check_output(
                    ["curl", "-fsS", "--config", "-", "--data-urlencode", "grant_type=client_credentials",
                     "--data-urlencode", f"resource={resource}", "--data-urlencode", "scope=read", issuer + "/token"],
                    input=f'header = "Authorization: Basic {basic}"\n', text=True))
                assert issued["token_type"] == "Bearer" and "refresh_token" not in issued
                report = json.loads(subprocess.check_output(
                    ["curl", "-fsS", "--config", "-", resource],
                    input=f'header = "Authorization: Bearer {issued["access_token"]}"\n', text=True))
                assert report == {"subject": "service:machine", "scopes": ["read"]}
                print("PASS issuer and resource in separate OpenAF processes, exercised with curl")
            except Exception:
                logs.seek(0)
                print(logs.read(), end="")
                raise
            finally:
                for process in reversed(processes):
                    process.terminate()
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait()


if __name__ == "__main__":
    main()
