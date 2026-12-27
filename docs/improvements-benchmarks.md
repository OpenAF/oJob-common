# Common jobs compatibility and benchmarks

The original tree was `5c5944ed7657736e300ac07241308df04fe0bdde` (also upstream HEAD at preflight). The implementation ends at `130ee83be1c776b76722e7c698991b603399f5fa`. Measurements were taken incrementally as each implementation became available. The process limit landed during the serial run before the queue and lifecycle tests executed. The final reporting commit only packages documentation and evidence. The local package version edit was excluded. The minimum remains `>=20251115`, with the original oJobs.yaml list unchanged.

## Reproduce

Run from the checkout root. The full suite uses Python 3, Node 22+, Chrome, Java, openssl, curl, the installed S3 oPack and local sibling openaf and openaf-opacks checkouts for cross-project tests. The pull request matrix runs a self-contained subset with H2, local channels and substitutes. The existing MCP OAuth performance driver is separate from the 24 original regression suites.

```sh
export OPENAF_JAR=/Applications/OpenAF/openaf.jar
export JAVA_TOOL_OPTIONS="-XX:TieredStopAtLevel=1 -Dopenaf.test.worker=true -XX:ActiveProcessorCount=2"
export OAF_JARGS=-XX:TieredStopAtLevel=1
SUITE_WORKERS=1 python3 .github/tests/run.py
ojob examples/common.yaml
unset JAVA_TOOL_OPTIONS OAF_JARGS

before=$(mktemp -d)
git archive 5c5944ed7657736e300ac07241308df04fe0bdde | tar -xf - -C "$before"
DEST=/tmp/inventory.json bash .github/bench/run.sh "$before" inventory
bash .github/bench/run.sh "$before" base > before.log
bash .github/bench/run.sh "$before" sql > materialised.log
bash .github/bench/run.sh . stream > streaming.log
bash .github/bench/run.sh "$before" legacyQueue > queue-before.log
bash .github/bench/run.sh . queue > queue-after.log
bash .github/bench/run.sh . final > workers.log
bash .github/bench/run.sh . catalogue > catalogue.log
python3 .github/bench/startup.py "$before" .
python3 .github/bench/summary.py before.log materialised.log streaming.log queue-before.log queue-after.log workers.log catalogue.log
```

Set `ROWS=1000000 INSERT_ONLY=1` or `READ_ONLY=1` before the SQL command to isolate a workload. `workers` runs the shell trials alone. The raw original inventory in [.github/bench/legacy.jsonl](../.github/bench/legacy.jsonl) records structured and free-text help, shortcuts, inferred arguments, assignments, chaining and dependencies. These static references are not an exhaustive contract for dynamic code.

## Measurement method

Local Apple M2 Pro, 16 GiB, macOS aarch64, ten processors visible to Java. OpenAF 20261227, Homebrew OpenJDK 27.0.1.0.3, `-Xms512m -Xmx4g` for both benchmark trees. Installed JAR SHA-256 `747fef4643670ecf8e1c3cfccb107d2380d03c2fe0e1486123a9ea55d4ba5bd5`. The sibling t8 checkout was at f860ca15 with local modifications and was only inspected. Runtime source and installed binaries may differ.

Each group has one warm-up and three timed repetitions. Times use a monotonic clock. Throughput divides the work count by median time. Three trials are insufficient for a meaningful p95, so the slowest measured sample is shown. Memory is the maximum sum of JVM heap pool high-water marks after GC and a per-trial reset. These peaks can occur at different instants. They are neither process RSS nor retained memory. Startup measures fresh ojob processes separately. Repeated trials share a JVM within each mode.

**Shared machine load varied considerably.** Some test and benchmark processes overlapped. Flags and datasets were fixed, but background load and JIT state were not controlled. Treat differences as observations, especially the slowdowns on unchanged paths. These runs cannot establish a sub-5% overhead guarantee or rule out regressions. Use serial runs on an idle host before setting a performance gate.

- Metrics use 100,000 calls to NET Port test with a constant local probe, including the job's normal argument validation. Enabled and disabled are compared within the new tree.
- SQL reads use H2 SYSTEM_RANGE, two columns, suppressed console formatting, 512-row chunks and a synchronous counter. Materialisation uses the original SQL Result. The 1M materialised warm-up was stopped after more than three minutes. A second isolated read-only attempt was stopped after five minutes without a completed warm-up. A thread dump sampled DB.q calling RhinoEngine.JSList.getList and newArray. This is a timeout observation, not evidence of heap exhaustion. No 1M materialised result is inferred. Inserts use the same repeated 0–999 values, truncate between samples and commit once per trial. Individual calls use the original DB.u primitive directly. Prepared calls use SQL Result with 1,000-row inputs and JDBC batches of 500, using an externally controlled transaction. The 1M individual trial was rerun separately.
- Shell trials exercise oJob sh with 2 ms simulated service time, 100 or 1,000 commands, one or eight workers. Mixed runs return a failing exit code for every tenth call. The original implementation stops at the first error so it has no equivalent full mixed run. SSH substitutes check exact output ordering and cleanup independently.
- Queue trials use a real ow.server.queue with a single consumer and a bounded producer that submits the next message during processing. Each 10,000-message trial includes 100 initial failures, of which ten are permanent. Baseline uses visibility expiry and a harness that stops its otherwise infinite worker at idle and quarantines the ten poison messages after their second attempt. Final uses one explicit retry with zero delay and verifies the dead-letter channel. This is a delivery test, not a 10,000-deep backlog. Separate fixtures exercise concurrent workers, visibility expiry, manual deletion, replay and stop during work.
- Catalogue trials scan every packaged top-level oJob YAML including the aggregator. Baseline inventory is the same scanner on the original tree. The new catalogue and validator have no historical equivalents. CI and provider tests do not require live database, mail or SSH credentials.

## Compatibility matrix

| Area | Preserved | Additional controls | Local evidence |
|---|---|---|---|
| All 127 prior jobs | Names, modules, dependencies, structured help arguments and outputs | Static metadata and diagnostics | compatibility.js compares the frozen inventory. Dynamic behaviour is sampled separately. |
| Email, SQL Result, HTTP Healthz, test JSON | Email belongs to oJob Send email, Healthz uses uri, lowercase noprofile takes precedence | Removed the duplicate mail shortcut on SQL Result. JSON now honors noProfile. | OpenAF registers only the first shortcut. SQL's copied declaration mapped mail arguments and supplied no query. catalogue.js checks registration metadata and both profile spellings. |
| SQL, SQL Batch, SQL RAID | Legacy result shape, SQL Batch autocommit and continueOnError, retained successful legacy handles | Binds, batches, external and atomic transactions, chunk acknowledgements, SQLs alias | H2, nulls, empty results, failed prepared batch, rollback, partial commit, 10K channel stream, owned and borrowed handles. RAID and non-H2 drivers untested. |
| SSH, shell, network, arrays, channels | Single-item and sequential defaults, exit checks and aggregate streams | Worker bounds, ordered results, deadlines and detail | SSH and network substitutes, real channel and e2e child jobs, no live SSH |
| Metrics | Independent legacy SQL records | Safe counters and exports | Concurrent count test, channel, JSON and OpenMetrics when available. Legacy metric.exception still includes error text. |
| Queue and processes | Envelope, idle polling, visibility, explicit acknowledgement, success/error callbacks | Bounded retries, dead letters, drain, status, stop and maxProcesses | Local channels, callback failure cleanup, shell launch and wait. Late work is awaited, not forcibly interrupted. |
| Discovery | Original includes unchanged | 139 jobs, 29 files, schema, advisory and strict checks | 121 with help, 127 with argument references, 19 with outputs, 14 with effects, 11 with capabilities, two curated examples, 32 shortcuts. Zero packaged diagnostics. Invalid fixtures are checked without execution. |

## Regression runs

The original baseline ran all 24 test files. The first runner accepted OpenAF exit code zero even when the profile loader failed. Counting that output as an error gives 20 clean passes and four unsuccessful runs. Retrying behavior, MCP workflows and Search UI succeeded. The two remaining assertions in security-regressions came from the missing embedded Browse contract. Commit a5983a5 loads it like the existing Browse fixture and preserves all 17 assertions. Follow-up runs passed.

| Stage | Clean suites | Unsuccessful on first run | Details |
|---|---:|---:|---|
| Baseline | 20 | 4 | Profile compilation race in behavior, MCP stdio timeout, Search UI startup timeout, Browse security fixture |
| Metrics | 24 | 2 | Shared profile cache failure in browse-core and original Browse security fixture |
| SQL | 22 | 5 | Readiness timeouts in mcp-oauth, mcp-workflows, oauth-issuer, search-oauth and search-ui. A separate workflows retry also failed the cancellation marker assertion. |
| Parallel | 24 | 4 | mcp-oauth, mcp-workflows, oauth-issuer and search-ui startup |
| Queue | 29 | 2 | A2B batch assertion passed on retry. MCP workflows timed out. |
| Catalogue | 29 | 3 | mcp-workflows, search-oauth and search-ui startup |
| Final serial run | 32 | 0 | All 24 original suites plus eight additions passed, including the updated process capacity test. |

No timeouts or assertions in the original fixture bodies were relaxed. The final serial runner sets the OpenAF test worker flag to prevent concurrent compilation of the user's profile. Local executions are not proof of hosted Actions, deployment or testing with third-party services.

| Runtime | Local PR subset | Evidence |
|---|---|---|
| Minimum 20251115 | 11/11 | Published repacked JAR SHA-256 `900dda94b8b5cacfe48d64d0f83c31eade5b33eff55b733131d8e76f70ef411a` |
| Stable 20261216 | 11/11 | Published repacked JAR SHA-256 `57fa156398a12fd30ff5df0943f1889aa78cfdcc37848632d01eec7937bdc05d` |
| Installed 20261227 | 11/11 | Local nightly, also used for the full suite |

For minimum and stable, the runner used temporary oaf and ojob launchers calling `java -XX:ActiveProcessorCount=2 -XX:TieredStopAtLevel=1 -Duser.home=<runtime-dir> -jar <runtime-dir>/openaf.jar` with script arguments or `--ojob -e` and the fixture path. Both repeated the queue, lifecycle and catalogue tests after adding the process limit. The broader suite depends on newer APIs and sibling projects and was run only on the installed runtime.

## Interpretation

The measured median of enabled versus disabled instrumentation was lower by 4.7%, but enabled had a worse maximum. Original versus final disabled took 26.89 versus 75.31 seconds. The startup and serial command trials were slower too. The large variance makes the disabled overhead and no-regression targets inconclusive. The 1M batch insert throughput ratio was 2.08×. Smaller batches missed the target. At 100K rows the streaming heap peak estimate fell 87.0% at the cost of lower throughput. Inspect the raw measurements before extrapolating to production drivers or environments.

The baseline and final queue harnesses each accounted for 9,990 completions and ten quarantined messages per trial. Only the final implementation handled the quarantine itself. The final median was 139.57 s versus 53.40 s for the baseline, a substantial slowdown in these runs. Mixed parallel trials checked 10 and 100 failures and retained all 100 and 1,000 output markers respectively. SSH execution closed all 100 controlled sessions, and both transfer directions closed ten each including one failure. These checks cover managed paths in the fixtures, not a general leak audit.

Two long-running shell wrappers reported a trailing `n.js: command not found` after the JavaScript completion markers because the wrapper was edited during those invocations. The enabled, worker and queue samples below all completed warm-up, three repetitions and their then-current count checks. The wrapper now checks the completion marker, and a fresh catalogue invocation succeeded. The 400,000-count benchmark assertion was added after the recorded metrics run. The separate concurrent metrics regression checks 400 increments.

## Detailed results

[Raw samples](../.github/bench/results) include warm-ups (index -1), milliseconds and heap pool peak bytes. Rebuild the timing table with `python3 .github/bench/summary.py .github/bench/results/*.log`. Legacy startup samples are recorded separately.

| Tree or mode | Workload | Items | Median ms | Max ms | Items/s | Peak MiB |
|---|---|---:|---:|---:|---:|---:|
| original | inventory | 27 | 1,339.88 | 2,070.80 | 20.2 | 173.7 |
| original | disabled | 100,000 | 26,885.83 | 35,991.77 | 3,719.4 | 731.8 |
| original | serial | 100 | 1,276.31 | 1,358.41 | 78.4 | 178.2 |
| original | serial | 1,000 | 9,809.30 | 11,728.27 | 101.9 | 369.2 |
| original | sql | 10,000 | 38.74 | 52.81 | 258,140.3 | 232.0 |
| original | individual | 10,000 | 102.42 | 165.97 | 97,637.9 | 59.8 |
| original | sql | 100,000 | 1,384.84 | 1,446.71 | 72,210.7 | 2,443.7 |
| original | individual | 100,000 | 280.93 | 334.97 | 355,957.7 | 375.7 |
| individual-1m | individual | 1,000,000 | 10,696.17 | 10,898.76 | 93,491.4 | 1,179.0 |
| stream | stream | 10,000 | 1,630.48 | 1,706.70 | 6,133.1 | 54.5 |
| stream | batch | 10,000 | 773.48 | 922.73 | 12,928.5 | 52.3 |
| stream | stream | 100,000 | 9,948.99 | 11,047.70 | 10,051.3 | 318.6 |
| stream | batch | 100,000 | 2,907.91 | 3,639.54 | 34,389.0 | 286.3 |
| stream | stream | 1,000,000 | 36,040.96 | 52,147.78 | 27,746.2 | 655.4 |
| stream | batch | 1,000,000 | 5,133.68 | 6,359.23 | 194,791.9 | 1,443.7 |
| workers | inventory | 28 | 4,159.28 | 6,769.86 | 6.7 | 179.7 |
| workers | disabled | 100,000 | 75,310.08 | 87,380.31 | 1,327.8 | 773.8 |
| workers | enabled | 100,000 | 71,742.27 | 116,439.92 | 1,393.9 | 759.9 |
| workers | serial | 100 | 2,167.35 | 2,483.39 | 46.1 | 178.3 |
| workers | parallel | 100 | 335.45 | 340.38 | 298.1 | 196.8 |
| workers | mixed | 100 | 320.65 | 324.03 | 311.9 | 196.8 |
| workers | serial | 1,000 | 30,499.17 | 55,442.85 | 32.8 | 499.7 |
| workers | parallel | 1,000 | 4,098.43 | 4,150.14 | 244.0 | 502.8 |
| workers | mixed | 1,000 | 3,548.19 | 3,713.36 | 281.8 | 502.7 |
| original-queue | legacyQueue | 10,000 | 53,398.54 | 72,306.15 | 187.3 | 519.4 |
| queue | queue | 10,000 | 139,572.78 | 151,141.74 | 71.6 | 398.6 |
| catalogue | inventory | 29 | 1,339.70 | 2,380.22 | 21.6 | 179.9 |
| catalogue | catalogue | 29 | 923.23 | 981.05 | 31.4 | 200.8 |
| catalogue | validate | 29 | 560.18 | 774.99 | 51.8 | 194.8 |
| original | Fresh launch | 1 | 19,813.22 | 22,734.31 | — | — |
| final | Fresh launch | 1 | 23,264.93 | 36,318.63 | — | — |
