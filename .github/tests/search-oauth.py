"""OAuth protects only oJobSearch's JSON API: a local issuer, an oJobSearch process and curl.

Run: OPENAF_JAR=/path/to/openaf.jar python3 .github/tests/search-oauth.py
"""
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
    deadline = time.monotonic() + 20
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


def status(url, headers=None):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=headers or {}), timeout=10) as response:
            return response.status, response.read().decode()
    except urllib.error.HTTPError as error:
        return error.code, ""


def main():
    jar = Path(os.environ["OPENAF_JAR"]).resolve()
    common = Path(__file__).resolve().parents[2]
    issuer_port, search_port = loopback_port(), loopback_port()
    while search_port == issuer_port:
        search_port = loopback_port()
    issuer = f"http://127.0.0.1:{issuer_port}"
    resource = f"http://127.0.0.1:{search_port}/search/api"
    env = dict(os.environ, OPENAF_OAUTH_SMOKE_CLIENT=secrets.token_urlsafe(),
               OPENAF_OAUTH_SMOKE_VERIFIER=secrets.token_urlsafe())
    java = ["java", "-jar", str(jar)]

    issuer_job = {
        "include": [str(common / "oJobOAuth.yaml")], "ojob": {"daemon": True},
        "todo": [{"(oauthServerStart)": issuer_port, "((oauth))": {
            "issuer": issuer, "allowLoopbackHTTP": True, "resources": {resource: {"scopes": ["search"]}},
            "clients": {
                "machine": {"clientSecretEnv": "OPENAF_OAUTH_SMOKE_CLIENT", "resources": {resource: ["search"]}},
                "verifier": {"clientSecretEnv": "OPENAF_OAUTH_SMOKE_VERIFIER", "resources": {resource: []}, "introspection": True},
            },
        }}],
    }

    with tempfile.TemporaryDirectory(prefix="openaf-search-oauth-") as directory:
        root = Path(directory)
        (root / "files").mkdir()
        (root / "files" / "report.txt").write_text("x", encoding="utf-8")
        search_job = {
            "include": ["oJobSearch.yaml"], "ojob": {"daemon": True},
            "todo": [
                {"(httpdStart)": search_port, "((host))": "127.0.0.1"},
                {"(httpdBrowse)": search_port, "((uri))": "/files", "((path))": str(root / "files"),
                 "((options))": {"query": {"enabled": True}}},
                {"(httpdSearch)": search_port, "((uri))": "/search",
                 "((sources))": [{"id": "files", "uri": "/files"}],
                 "((oauth))": {
                     "issuer": issuer, "resource": resource, "allowLoopbackHTTP": True, "validation": "introspection",
                     "introspectionURL": issuer + "/introspect", "clientId": "verifier",
                     "clientSecretEnv": "OPENAF_OAUTH_SMOKE_VERIFIER", "requiredScopes": ["search"]}},
            ],
        }
        (root / "issuer.yaml").write_text(json.dumps(issuer_job), encoding="utf-8")
        (root / "search.yaml").write_text(json.dumps(search_job), encoding="utf-8")
        processes = []
        with (root / "servers.log").open("w+", encoding="utf-8") as logs:
            try:
                processes.append(subprocess.Popen(java + ["--ojob", "-e", "issuer.yaml"], cwd=root,
                                                   env=env, stdout=logs, stderr=logs))
                wait_http(issuer + "/.well-known/oauth-authorization-server", processes[0])
                processes.append(subprocess.Popen(java + ["--ojob", "-e", str(root / "search.yaml")], cwd=common,
                                                   env=env, stdout=logs, stderr=logs))
                wait_http(f"http://127.0.0.1:{search_port}/search", processes[1])

                # The browser form stays public; only the API is a protected resource.
                assert status(f"http://127.0.0.1:{search_port}/search")[0] == 200
                assert status(resource + "?q=report")[0] == 401
                assert status(resource + "?q=report", {"Authorization": "Bearer not-a-token"})[0] == 401

                basic = base64.b64encode(("machine:" + env["OPENAF_OAUTH_SMOKE_CLIENT"]).encode()).decode()
                issued = json.loads(subprocess.check_output(
                    ["curl", "-fsS", "--config", "-", "--data-urlencode", "grant_type=client_credentials",
                     "--data-urlencode", f"resource={resource}", "--data-urlencode", "scope=search", issuer + "/token"],
                    input=f'header = "Authorization: Basic {basic}"\n', text=True))
                code, body = status(resource + "?q=report", {"Authorization": "Bearer " + issued["access_token"]})
                assert code == 200, code
                result = json.loads(body)
                assert result["query"] == "report" and result["sources"][0]["rows"][0]["label"] == "report.txt", result
                print("PASS oJobSearch API protected by OAuth; search form left public")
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
