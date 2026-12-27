"""Run from checkout root. Give filenames for a subset."""
import concurrent.futures, os, pathlib, subprocess, sys
root = pathlib.Path('.github/tests')
env = dict(os.environ, BROWSE_SOURCE=os.getcwd())
env.setdefault('OPENAF_JAR', '/Applications/OpenAF/openaf.jar')
def run(file):
    cmd = {'py':['python3'], 'cjs':['node'], 'js':['oaf','-f'], 'yaml':['ojob']}[file.suffix[1:]]
    if file.name == 'browse-keyboard-shortcuts.js': cmd = ['node']
    try:
        p = subprocess.run(cmd+[str(file)], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=180)
        print(p.stdout.decode(errors='replace'), flush=True)
        expected = {
            'catalogue.js': b'PASS catalogue',
            'compatibility.js': b'PASS compatibility',
            'queue.js': b'PASS queue',
            'parallel.js': b'PASS parallel',
            'common.js': b'PASS common',
            'legacy.yaml': b'[{"N":7}]',
        }
        if (expected.get(file.name, b'') not in p.stdout
                or b'Error while executing operation' in p.stdout
                or (file.suffix == '.yaml' and (b'PASS ' not in p.stdout or b'| ERROR ' in p.stdout))):
            p.returncode = 1
        print('SUITE', file.name, p.returncode, flush=True)
        return p.returncode
    except Exception as e:
        print('SUITE', file.name, 'ERROR', e, flush=True)
        return 1
files = [root/f for f in sys.argv[1:]] or sorted(f for f in root.iterdir() if f.suffix in ('.js','.py','.cjs','.yaml') and f.name not in ('run.py','mcp-oauth-benchmark.py'))
with concurrent.futures.ThreadPoolExecutor(int(os.environ.get('SUITE_WORKERS', 4))) as pool:
    sys.exit(int(any(list(pool.map(run, files)))))
