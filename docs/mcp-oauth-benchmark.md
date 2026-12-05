# MCP OAuth benchmark

Measured on macOS 27 arm64, Apple M2 Pro (10 cores, 16 GiB), with OpenJDK
27.0.1 and the OpenAF 20261205 build from the OAuth implementation. Each row
is 960 successful HTTP MCP initialization requests over loopback. Before
measurement the process handled 960 unauthenticated requests, followed by
150 warmup calls before each row. Workers reused HTTP connections. The
external validator and introspection endpoint ran on loopback. The JWT
rotation rows begin with a new signing key and include the first refresh.

| Authentication | Workers | Requests/s | Median ms | p95 ms | p99 ms | Max ms | Server CPU s | Peak RSS MiB | Provider calls |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| No authentication | 1 | 1,845 | 0.509 | 0.638 | 1.576 | 3.772 | 1.80 | 1,124 | 0 |
| Static bearer | 1 | 2,012 | 0.483 | 0.543 | 0.786 | 3.315 | 1.15 | 1,132 | 0 |
| External validation | 1 | 713 | 1.327 | 1.792 | 4.388 | 5.183 | 4.18 | 1,231 | 960 |
| JWT, cached keys | 1 | 1,221 | 0.729 | 1.049 | 2.837 | 4.891 | 2.36 | 1,247 | 0 |
| JWT, new signing key | 1 | 1,472 | 0.650 | 0.758 | 1.366 | 5.403 | 1.84 | 1,263 | 2 |
| Introspection, uncached | 1 | 1,278 | 0.746 | 0.939 | 2.736 | 6.513 | 2.17 | 1,291 | 960 |
| Introspection, cached | 1 | 2,007 | 0.476 | 0.532 | 0.905 | 3.930 | 1.02 | 1,301 | 0 |
| No authentication | 8 | 6,909 | 1.001 | 1.926 | 3.619 | 4.843 | 0.77 | 1,307 | 0 |
| Static bearer | 8 | 7,072 | 0.987 | 1.931 | 2.843 | 7.826 | 0.93 | 1,327 | 0 |
| External validation | 8 | 2,337 | 3.009 | 5.956 | 8.536 | 10.814 | 2.61 | 1,379 | 960 |
| JWT, cached keys | 8 | 5,155 | 1.214 | 2.567 | 5.422 | 6.889 | 1.29 | 1,362 | 0 |
| JWT, new signing key | 8 | 5,615 | 1.122 | 2.467 | 4.081 | 6.074 | 1.04 | 1,396 | 2 |
| Introspection, uncached | 8 | 3,576 | 1.908 | 3.845 | 6.844 | 9.257 | 1.63 | 1,440 | 960 |
| Introspection, cached | 8 | 6,330 | 1.042 | 2.218 | 4.215 | 6.606 | 0.97 | 1,452 | 0 |

Cached JWT validation sent no provider requests during either sample. A key
rotation sent one metadata and one JWKS request at each concurrency. Each
external-validator or uncached-introspection request sent one provider request.
The introspection cache was warm by the start of the measured interval.

CPU is user plus system time reported for the OpenAF process. RSS is its
sampled peak for the interval. One JVM served all modes in sequence, so the
RSS figures include accumulated JVM and HTTP state. These are local samples
of initialization latency, with no WAN delay, production TLS proxy or tool
workload. Sample ordering and JVM compilation can affect comparisons.

Reproduce from the oJob-common checkout:

```sh
OPENAF_JAR=/absolute/path/to/rebuilt/openaf.jar python3 -B .github/tests/mcp-oauth-benchmark.py
```
