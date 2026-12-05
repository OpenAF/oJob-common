"""Measure HTTP MCP authentication with local provider endpoints.

OPENAF_JAR=/path/to/openaf.jar python3 .github/tests/mcp-oauth-benchmark.py
"""

from concurrent.futures import ThreadPoolExecutor
import http.client
import json
import math
import os
from pathlib import Path
import runpy
import statistics
import subprocess
import tempfile
import threading
import time

fixtures = runpy.run_path(str(Path(__file__).with_name("mcp-oauth.py")))
SigningKey, Provider = fixtures["SigningKey"], fixtures["Provider"]
port, serve = fixtures["port"], fixtures["serve"]
http_server = fixtures["http"].server
REQUESTS = 960
WORKERS = (1, 8)
BODY = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}})


def sample(pid):
    cpu, rss = subprocess.check_output(["ps", "-p", str(pid), "-o", "time=,rss="], text=True).split()
    seconds = 0.0
    for part in cpu.split(":"):
        seconds = seconds * 60 + float(part)
    return seconds, int(rss) / 1024


def call(connection, path, token):
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    start = time.perf_counter()
    connection.request("POST", path, BODY, headers)
    response = connection.getresponse()
    content = response.read()
    assert response.status == 200 and "serverInfo" in json.loads(content)["result"], (response.status, content)
    return (time.perf_counter() - start) * 1000


def load(number, path, token, workers):
    def group():
        connection = http.client.HTTPConnection("127.0.0.1", number, timeout=10)
        try:
            return [call(connection, path, token) for _ in range(REQUESTS // workers)]
        finally:
            connection.close()

    with ThreadPoolExecutor(max_workers=workers) as pool:
        return [latency for run in pool.map(lambda _: group(), range(workers)) for latency in run]


def run(tmp, provider):
    number = port()
    origin = f"http://127.0.0.1:{number}"
    provider.opaque = origin + "/uncached"
    key = SigningKey(tmp / "before.pem", "before")
    other = SigningKey(tmp / "after.pem", "after")
    provider.key = key
    base = {"issuer": provider.issuer, "allowLoopbackHTTP": True, "refreshCooldownMs": 100}

    def endpoint(path, **options):
        return {"(httpdMCP)": number, "((uri))": path, **{f"(({k}))": v for k, v in options.items()}}

    def oauth(path, **extra):
        return {**base, "resource": origin + path, **extra}

    introspect = {"validation": "introspection", "clientId": "fixture", "clientSecretEnv": "OJOB_FIXTURE_CLIENT_SECRET"}
    job = {
        "include": ["oJobMCP.yaml"], "ojob": {"daemon": True, "sequential": True},
        "todo": [
            {"(httpdStart)": number, "((host))": "127.0.0.1"},
            endpoint("/none"),
            endpoint("/static", authtoken="fixture-static"),
            endpoint("/external", authapiurl=provider.origin + "/legacy"),
            endpoint("/jwt", oauth=oauth("/jwt")),
            endpoint("/rotate", oauth=oauth("/rotate")),
            endpoint("/uncached", oauth=oauth("/uncached", **introspect)),
            endpoint("/cached", oauth=oauth("/cached", **introspect, introspectionCacheTTL=60000))
        ]
    }
    env = {**os.environ, "OJOB_FIXTURE_CLIENT_SECRET": "fixture-secret"}
    counts = lambda: (provider.legacy_requests, provider.metadata_requests, provider.jwks_requests, provider.introspection_requests)
    with serve(job, tmp, 7, env) as (process, _):
        load(number, "/none", None, 8)
        for workers in WORKERS:
            provider.key = key
            jwt = key.token(provider.issuer, origin + "/jwt")
            old = key.token(provider.issuer, origin + "/rotate")
            new = other.token(provider.issuer, origin + "/rotate")
            for path, token in [("/none", None), ("/static", "fixture-static"), ("/external", "legacy-external"),
                                ("/jwt", jwt), ("/rotate", new), ("/uncached", "valid-opaque"),
                                ("/cached", "valid-opaque")]:
                if path in ("/uncached", "/cached"):
                    provider.opaque = origin + path
                connection = http.client.HTTPConnection("127.0.0.1", number)
                for _ in range(150):
                    call(connection, path, old if path == "/rotate" else token)
                connection.close()
                if path == "/rotate":
                    time.sleep(.11)
                    provider.key = other
                previous_counts = counts()
                cpu_before, _ = sample(process.pid)
                stop = threading.Event()
                memory = []

                def watch():
                    while not stop.is_set():
                        memory.append(sample(process.pid)[1])
                        stop.wait(.07)

                monitor = threading.Thread(target=watch)
                monitor.start()
                try:
                    start = time.perf_counter()
                    latencies = sorted(load(number, path, token, workers))
                    elapsed = time.perf_counter() - start
                finally:
                    stop.set()
                    monitor.join()
                cpu_after, rss_after = sample(process.pid)
                print(json.dumps({
                    "mode": path[1:], "concurrency": workers, "requests": len(latencies),
                    "requests_s": round(len(latencies) / elapsed), "median_ms": round(statistics.median(latencies), 3),
                    "p95_ms": round(latencies[math.ceil(.95 * len(latencies)) - 1], 3),
                    "p99_ms": round(latencies[math.ceil(.99 * len(latencies)) - 1], 3),
                    "max_ms": round(latencies[-1], 3),
                    "server_cpu_s": round(cpu_after - cpu_before, 3), "server_peak_rss_mib": round(max(memory + [rss_after])),
                    "validator_metadata_jwks_introspection_calls": [a - b for a, b in zip(counts(), previous_counts)]
                }), flush=True)
                if path == "/rotate":
                    provider.key = key
                    time.sleep(.11)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ojob-oauth-benchmark-") as directory:
        with http_server.ThreadingHTTPServer(("127.0.0.1", 0), Provider) as provider:
            provider.origin = f"http://127.0.0.1:{provider.server_port}"
            provider.issuer = provider.origin + "/realm"
            provider.legacy_requests = provider.metadata_requests = provider.jwks_requests = provider.introspection_requests = 0
            thread = threading.Thread(target=provider.serve_forever, daemon=True)
            thread.start()
            try:
                run(Path(directory), provider)
            finally:
                provider.shutdown()
                thread.join()
