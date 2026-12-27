#!/usr/bin/env python3
"""Runs Slither on every contract of this repository and compares the results with triage.json.

  python3 -m venv venv && . venv/bin/activate
  pip install --require-hashes -r contracts/slither/requirements.txt
  python3 contracts/slither/run.py              the check: exit 1 on a result that is not in triage.json, or a stale entry
  python3 contracts/slither/run.py --self-test  proves that the check fails when it has to
  python3 contracts/slither/run.py --list       prints every result as JSON, in the form of triage.json

Linux x86-64 (the pinned compiler). The first run downloads the compiler and OpenZeppelin into slither/cache and checks
their sha256 against pins.json; later runs work offline. Only the Python standard library is used here.
"""
import argparse
import collections
import concurrent.futures
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)  # contracts/
CACHE = os.path.join(HERE, 'cache')
IDENTITY = ('check', 'impact', 'confidence', 'file', 'contract', 'function', 'code', 'functionHash', 'contractHash')


def fail(text):
    print(f'FAIL  {text}', file=sys.stderr)
    sys.exit(1)


def read_json(path):
    with open(path, encoding='utf-8') as f:
        return json.load(f)


def sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()


# ---- pinned downloads ----

def setup(pins):
    """The compiler and the libraries, each checked against its sha256 on every run."""
    os.makedirs(CACHE, exist_ok=True)
    for d in pins['downloads']:
        packed = d['url'].endswith('.tgz')
        target = os.path.join(CACHE, d['to'])
        file = target + '.tgz' if packed else target
        if not os.path.exists(file):
            subprocess.run(['curl', '-fsSL', '--retry', '3', '-o', file + '.part', d['url']], check=True)
            os.replace(file + '.part', file)
        if sha256(file) != d['sha256']:
            fail(f'{file} does not have the pinned sha256')
        if not packed:
            os.chmod(file, 0o755)
            continue
        # unpacked again on every run, so what is compiled is always what was checked
        shutil.rmtree(target, ignore_errors=True)
        with tarfile.open(file) as t:
            for m in t.getmembers():
                name = m.name.split('/', 1)[1] if '/' in m.name else ''
                if not m.isfile() or not name.endswith('.sol') or '..' in name.split('/'):
                    continue
                out = os.path.join(target, *name.split('/'))
                os.makedirs(os.path.dirname(out), exist_ok=True)
                with open(out, 'wb') as f:
                    f.write(t.extractfile(m).read())


def check_tool(pins):
    if not shutil.which('slither'):
        fail('slither is not installed: pip install --require-hashes -r contracts/slither/requirements.txt')
    version = subprocess.run(['slither', '--version'], capture_output=True, text=True).stdout.strip()
    if version != pins['slither']:
        fail(f'Slither {version} is installed, {pins["slither"]} is pinned')
    listed = subprocess.run(['slither', '--list-detectors-json'], capture_output=True, text=True).stdout
    count = len(json.loads(listed))
    if count != pins['detectors']:
        fail(f'{count} detectors, {pins["detectors"]} are expected')


def check_config():
    """Nothing may be switched off by the configuration or inside a source."""
    config = read_json(os.path.join(ROOT, 'slither.config.json'))
    allowed = {'solc', 'solc_args', 'solc_remaps', 'filter_paths', 'disable_color'}
    if set(config) - allowed:
        fail(f'slither.config.json: only {", ".join(sorted(allowed))} are allowed, found {", ".join(sorted(set(config) - allowed))}')
    if config['filter_paths'] != 'slither/cache/openzeppelin-':
        fail('slither.config.json: only OpenZeppelin may be filtered out')


# ---- running ----

def sources(root, folders, skip):
    found = []
    for folder in folders:
        for at, dirs, names in os.walk(os.path.join(root, folder)):
            dirs.sort()
            for n in sorted(names):
                file = os.path.relpath(os.path.join(at, n), root).replace(os.sep, '/')
                if n.endswith('.sol') and not any(file.startswith(s.rstrip('/') + '/') for s in skip):
                    found.append(file)
    if not found:
        fail(f'no .sol file in {", ".join(folders)}')
    return found


def squeeze(text):
    """Source text without comments and with single spaces, so that neither moves a result."""
    text = re.sub(r'("(?:\\.|[^"\\\n])*")|/\*.*?\*/|//[^\n]*', lambda m: m.group(1) or ' ', text, flags=re.S)
    return re.sub(r'\s+', ' ', text).strip()


def text_of(root, mapping):
    with open(os.path.join(root, mapping['filename_relative']), 'rb') as f:
        data = f.read()
    return squeeze(data[mapping['start']:mapping['start'] + mapping['length']].decode('utf-8', 'replace'))


def parent_of(element, kind):
    """The function or contract an element belongs to (itself, if it is one)."""
    while element:
        if element['type'] == kind:
            return element
        element = element.get('type_specific_fields', {}).get('parent')
    return None


def short_hash(text):
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def signature(function):
    return function['type_specific_fields']['signature']


def entry(root, result):
    elements = result['elements']
    first = elements[0] if elements else {}
    contract, function = parent_of(first, 'contract'), parent_of(first, 'function')
    # the flagged places in the order Slither gives them: the expression of a node, the declaration of a variable, and for a
    # function or contract its name (the text of the function itself is in functionHash)
    code, touched = [], []
    for e in elements:
        f = parent_of(e, 'function')
        if f and f not in touched:
            touched.append(f)
        if e['type'] == 'function':
            c = parent_of(e, 'contract')
            code.append(f"{c['name'] + '.' if c else ''}{signature(e)}")
        elif e['type'] == 'contract':
            code.append(e['name'])
        else:
            code.append(text_of(root, e['source_mapping']))
    texts = [text_of(root, f['source_mapping']) for f in touched]
    # a reason for a High or Medium result can rest on the rest of the contract (a guard in the calling function, who may call),
    # so these are tied to the code of the whole contract: any change of it asks for a new look
    serious = contract and result['impact'] in ('High', 'Medium')
    return {
        'check': result['check'],
        'impact': result['impact'],
        'confidence': result['confidence'],
        'file': first['source_mapping']['filename_relative'] if first else '',
        'contract': contract['name'] if contract else '',
        'function': signature(function) if function else '',
        'code': code,
        'functionHash': short_hash('\n'.join(texts)) if texts else '',
        'contractHash': short_hash(text_of(root, contract['source_mapping'])) if serious else '',
    }


def analyse(root, file):
    """All results of one source file. A file that does not compile, or an analysis that breaks off, is a failure."""
    with open(os.path.join(root, file), encoding='utf-8') as f:
        if re.search(r'slither-disable', f.read()):
            return file, None, 'slither-disable comments are not allowed: a result belongs in triage.json'
    with tempfile.TemporaryDirectory() as tmp:
        out = os.path.join(tmp, 'out.json')
        run = subprocess.run(['slither', file, '--config-file', 'slither.config.json', '--json', out], cwd=root, capture_output=True, text=True)
        if not os.path.exists(out):
            return file, None, run.stderr[-2000:] or 'no output'
        report = read_json(out)
    if not report.get('success'):
        return file, None, str(report.get('error'))[-2000:]
    return file, [entry(root, r) for r in (report['results'] or {}).get('detectors') or []], None


def run_all(root, files, jobs):
    results, broken = {}, []
    with concurrent.futures.ThreadPoolExecutor(jobs) as pool:
        for file, found, error in pool.map(lambda f: analyse(root, f), files):
            if error:
                broken.append(f'{file}: {error}')
            else:
                results[file] = found
    if broken:
        fail('not analysed:\n  ' + '\n  '.join(broken))
    # a file that imports another file of ours reports the results of that one as well: each counts once, in its own file
    merged = []
    for file in files:
        own = [r for r in results[file] if r['file'] == file]
        merged += own
        for r in results[file]:
            if r['file'] != file and r not in results.get(r['file'], []) and r not in merged:
                merged.append(r)
    return merged


# ---- comparing ----

def key(e):
    return json.dumps([e.get(k) for k in IDENTITY], sort_keys=True)


def compare(found, triage):
    """Results without an entry, and entries without a result (both counted, for results that are equal in every field).

    Slither does not give every result in every run: its data flow depends on the order of Python sets. An entry marked
    "sometimes" may therefore be without a result. A result without an entry is never excused."""
    have, want = collections.Counter(map(key, found)), collections.Counter(map(key, triage))
    unknown, stale = [], []
    for e in found:
        if have[key(e)] > want[key(e)]:
            have[key(e)] -= 1
            unknown.append(e)
    have = collections.Counter(map(key, found))
    for e in triage:
        if want[key(e)] > have[key(e)]:
            want[key(e)] -= 1
            if not e.get('sometimes'):
                stale.append(e)
    return unknown, stale


def check_triage(triage):
    for e in triage['results']:
        if not e.get('verdict') in triage['verdicts'] or len(e.get('reason', '')) < 20:
            fail(f'triage.json: {e.get("check")} in {e.get("file")} {e.get("function")} has no verdict or reason')


def line(e):
    return f"{e['impact']:<13} {e['check']}  {e['file']}  {e['contract']}.{e['function']}  {' | '.join(e['code'])[:160]}"


def report(files, found, unknown, stale):
    counts = collections.Counter(e['impact'] for e in found)
    print(f"{len(files)} files, {len(found)} results: " + ', '.join(f'{k} {counts[k]}' for k in ('High', 'Medium', 'Low', 'Informational', 'Optimization')))
    for e in unknown:
        print('NEW OR CHANGED  ' + line(e))
    for e in stale:
        print('NO LONGER FOUND ' + line(e))
    if unknown or stale:
        print(f'FAIL  {len(unknown)} results without an entry in the triage file, {len(stale)} entries without a result')
        return 1
    print('PASS  every result has its entry in the triage file, and no entry is out of date')
    return 0


# ---- the check of the check ----

BUG = '''// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

contract SelfTestReentrancy {
    mapping(address => uint256) public balances;

    function deposit() external payable {
        balances[msg.sender] += msg.value;
    }

    function withdraw() external {
        uint256 amount = balances[msg.sender];
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok);
        balances[msg.sender] = 0;
    }
}
'''


def self_test(triage):
    """In a scratch copy: the result passes as it is, and fails with a known bug, a changed function or a stale entry."""
    probe = 'src/OysBioWoysUnwrapper.sol'
    want = [e for e in triage['results'] if e['file'] == probe]
    ok = True

    def expect(name, condition):
        nonlocal ok
        ok = ok and condition
        print(f"{'ok   ' if condition else 'WRONG'} {name}")

    with tempfile.TemporaryDirectory() as tmp:
        shutil.copytree(os.path.join(ROOT, 'src'), os.path.join(tmp, 'src'))
        shutil.copy(os.path.join(ROOT, 'slither.config.json'), tmp)
        os.makedirs(os.path.join(tmp, 'slither'))
        os.symlink(CACHE, os.path.join(tmp, 'slither', 'cache'))
        path = os.path.join(tmp, probe)
        with open(path, encoding='utf-8') as f:
            original = f.read()

        def results(*files):
            return run_all(tmp, list(files), len(files))

        def write(text):
            with open(path, 'w', encoding='utf-8') as f:
                f.write(text)

        expect('unchanged source passes', compare(results(probe), want) == ([], []))
        with open(os.path.join(tmp, 'src', 'SelfTestReentrancy.sol'), 'w', encoding='utf-8') as f:
            f.write(BUG)
        unknown, stale = compare(results(probe, 'src/SelfTestReentrancy.sol'), want)
        expect('a contract with a reentrancy bug fails', any(e['check'] == 'reentrancy-eth' and e['contract'] == 'SelfTestReentrancy' for e in unknown) and not stale)
        write(original.replace('pragma solidity', '\n\n// moved\npragma solidity', 1))
        expect('moved lines and new comments still pass', compare(results(probe), want) == ([], []))
        write(original.replace('if (busy) revert Busy();', '', 1))
        unknown, stale = compare(results(probe), want)
        expect('a function that lost its lock fails', original.count('if (busy) revert Busy();') == 1 and bool(unknown) and bool(stale))
        write(original)
        gone = dict(want[0], code=['gone'])
        found = results(probe)
        expect('an entry without a result fails', len(compare(found, want + [gone])[1]) == 1)
        expect('an entry marked "sometimes" may be without a result', compare(found, want + [dict(gone, sometimes=True)]) == ([], []))
    return 0 if ok else 1


def main():
    p = argparse.ArgumentParser(description='Slither on every contract, compared with triage.json')
    p.add_argument('--root', default=ROOT, help='folder that holds slither.config.json and the sources (default: contracts/)')
    p.add_argument('--src', nargs='+', default=['src'], help='folders with sources, below --root')
    p.add_argument('--skip', nargs='*', default=[], help='folders left out')
    p.add_argument('--triage', default=os.path.join(HERE, 'triage.json'))
    p.add_argument('--jobs', type=int, default=min(4, os.cpu_count() or 1))
    p.add_argument('--list', action='store_true')
    p.add_argument('--self-test', action='store_true')
    a = p.parse_args()
    pins = read_json(os.path.join(HERE, 'pins.json'))
    check_tool(pins)
    check_config()
    setup(pins)
    if a.list:
        print(json.dumps(run_all(a.root, sources(a.root, a.src, a.skip), a.jobs), indent=2, ensure_ascii=False))
        return 0
    triage = read_json(a.triage)
    check_triage(triage)
    if a.self_test:
        return self_test(triage)
    files = sources(a.root, a.src, a.skip)
    found = run_all(a.root, files, a.jobs)
    return report(files, found, *compare(found, triage['results']))


if __name__ == '__main__':
    sys.exit(main())
