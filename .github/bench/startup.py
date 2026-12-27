"""Measure identical e2e launches in two checkouts. Run from final root."""
import os, pathlib, subprocess, sys, time
fixture = pathlib.Path('.github/tests/legacy.yaml').resolve()
for root in sys.argv[1:]:
    for i in range(-1,3):
        start = time.monotonic()
        result = subprocess.run(['ojob',str(fixture)],cwd=root,
            env=dict(os.environ,OAF_JARGS='-Xms512m -Xmx4g'),
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT,timeout=180,check=True)
        elapsed = (time.monotonic()-start)*1000
        if b'PASS legacy' not in result.stdout or b'[{"N":7}]' not in result.stdout:
            raise RuntimeError(result.stdout.decode(errors='replace'))
        print('LAUNCH',root,i,elapsed,flush=True)
