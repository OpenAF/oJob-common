"""Summarise OpenAF SAMPLE records. Ignore warm-up, reject partial groups."""
import collections
import json
import statistics
import sys

print('File | Workload | N | Runs | Median ms | Max ms | Items/s | Peak heap pools MiB')
print('---|---|---:|---:|---:|---:|---:|---:')
for path in sys.argv[1:]:
    samples = collections.defaultdict(list)
    with open(path) as log:
        for line in log:
            if line.startswith('SAMPLE '):
                label, n, i, ms, peak = json.loads(line[7:])
                samples[label,n].append((i, ms, peak))
    for (label,n),group in samples.items():
        if [r[0] for r in group] != [-1,0,1,2]:
            print(f'{path} | {label} | {n} | incomplete | — | — | — | —')
            continue
        _,times,peaks = zip(*group[1:])
        t = statistics.median(times)
        print(f'{path} | {label} | {n} | 3 | {t:.2f} | {max(times):.2f} | {1000*n/t:.1f} | {max(peaks)/1048576:.1f}')
