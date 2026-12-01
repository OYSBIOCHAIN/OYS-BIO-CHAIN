import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, '..', 'src');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

const MUTANTS = [
  // OysBioGrantVesting (revocable grant, 1 December 2026)
  { file: 'OysBioGrantVesting.sol', suite: 'test/GrantVesting.t.sol', name: 'grant: anybody may revoke',
    from: '    function revoke() external returns (uint256 returned) {\n        if (msg.sender != grantor) revert NotGrantor();\n', to: '    function revoke() external returns (uint256 returned) {\n' },
  { file: 'OysBioGrantVesting.sol', suite: 'test/GrantVesting.t.sol', name: 'grant: revoke takes back what is already due',
    from: '        uint256 kept = vestedAmount(block.timestamp);\n', to: '        uint256 kept = released;\n' },
  { file: 'OysBioGrantVesting.sol', suite: 'test/GrantVesting.t.sol', name: 'grant: a second revoke is accepted',
    from: '        if (revoked) revert AlreadyRevoked();\n        uint256 kept', to: '        uint256 kept' },
  { file: 'OysBioGrantVesting.sol', suite: 'test/GrantVesting.t.sol', name: 'grant: dates still count after the revoke',
    from: '        if (revoked) return revokedTotal;\n', to: '' },
  { file: 'OysBioGrantVesting.sol', suite: 'test/GrantVesting.t.sol', name: 'grant: release pays the caller',
    from: '        address to = beneficiary;\n', to: '        address to = msg.sender;\n' },
  { file: 'OysBioGrantVesting.sol', suite: 'test/GrantVesting.t.sol', name: 'grant: any address may be confirmed',
    from: 'if (next == address(0) || next != pendingBeneficiary) revert WrongPendingBeneficiary();', to: 'if (next == address(0)) revert WrongPendingBeneficiary();' },
  { file: 'OysBioGrantVesting.sol', suite: 'test/GrantVesting.t.sol', name: 'grant: anybody may propose a beneficiary',
    from: '        if (msg.sender != beneficiary) revert NotBeneficiary();\n', to: '' },
  { file: 'OysBioGrantVesting.sol', suite: 'test/GrantVesting.t.sol', name: 'grant: recoverExcess before the revoke',
    from: '        if (!revoked) revert NotRevoked();\n', to: '' },
  { file: 'OysBioGrantVesting.sol', suite: 'test/GrantVesting.t.sol', name: 'grant: recoverExcess takes the claimable part too',
    from: '        amount = address(this).balance - (revokedTotal - released);\n', to: '        amount = address(this).balance;\n' },
  { file: 'OysBioVesting.sol', suite: 'test/Vesting.t.sol', name: 'releases one date ahead of schedule',
    from: '        return lo;\n', to: '        return lo < _releaseTimes.length ? lo + 1 : lo;\n' },
  { file: 'OysBioVesting.sol', suite: 'test/Vesting.t.sol', name: 'state updated after the transfer (reentrancy)',
    from: '        released += amount; // before the transfer: a reentrant call finds nothing to release\n        address to = beneficiary;\n        (bool ok, ) = to.call{value: amount}("");\n',
    to: '        address to = beneficiary;\n        (bool ok, ) = to.call{value: amount}("");\n        released += amount;\n' },
  { file: 'OysBioVesting.sol', suite: 'test/Vesting.t.sol', name: 'parts rounded up instead of down',
    from: '(total() * due) / len', to: '(total() * due + len - 1) / len' },
  { file: 'OysBioVesting.sol', suite: 'test/Vesting.t.sol', name: 'duplicate dates accepted',
    from: 'if (releaseTimes_[i] <= releaseTimes_[i - 1]) revert BadSchedule();', to: 'if (releaseTimes_[i] < releaseTimes_[i - 1]) revert BadSchedule();' },
  { file: 'OysBioVesting.sol', suite: 'test/Vesting.t.sol', name: 'pays the caller instead of the beneficiary',
    from: '        address to = beneficiary;\n', to: '        address to = msg.sender;\n' },
  { file: 'OysBioVesting.sol', suite: 'test/Vesting.t.sol', name: 'empty schedule accepted',
    from: 'if (n == 0 || n > MAX_RELEASES) revert BadSchedule();', to: 'if (n > MAX_RELEASES) revert BadSchedule();' },
  { file: 'OysBioMultiSender.sol', suite: 'test/MultiSender.t.sol', name: 'reentrancy guard removed (equal native)',
    from: /(function disperseNativeEqual[\s\S]*?)\n\s*nonReentrant/, to: '$1' },
  { file: 'OysBioMultiSender.sol', suite: 'test/MultiSender.t.sol', name: 'overpayment kept instead of refused',
    from: 'if (msg.value != total) revert ValueMismatch(total, msg.value);', to: 'if (msg.value < total) revert ValueMismatch(total, msg.value);', all: true },
  { file: 'OysBioMultiSender.sol', suite: 'test/MultiSender.t.sol', name: 'token batch skips the first recipient',
    from: '        _checkToken(token, total);\n        for (uint256 i; i < n;) {', to: '        _checkToken(token, total);\n        for (uint256 i = 1; i < n;) {' },
  { file: 'OysBioMultiSender.sol', suite: 'test/MultiSender.t.sol', name: 'failed OYS transfer ignored',
    from: '        if (!ok) revert NativeTransferFailed(index, recipient);\n', to: '\n' },
  { file: 'OysBioMultiSender.sol', suite: 'test/MultiSender.t.sol', name: 'zero address accepted as recipient',
    from: 'if (recipient == address(0) || recipient == address(this))', to: 'if (recipient == address(this))' },
  { file: 'OysBioMultiSender.sol', suite: 'test/MultiSender.t.sol', name: 'zero amount accepted',
    from: '            if (a == 0) revert ZeroAmount(i);\n', to: '\n' },
  { file: 'OysBioMultiSender.sol', suite: 'test/MultiSender.t.sol', name: 'custom total may overflow (unchecked)',
    from: '            total += a;\n', to: '            unchecked { total += a; }\n' },
  { file: 'OysBioMultiSender.sol', suite: 'test/MultiSender.t.sol', name: 'equal total may overflow (unchecked)',
    from: '        uint256 total = amount * n;\n        if (msg.value != total)', to: '        uint256 total;\n        unchecked { total = amount * n; }\n        if (msg.value != total)' },
  { file: 'OysBioMultiSenderV2.sol', suite: 'test/Governance.t.sol', name: 'pause ignored by the equal native disperse',
    from: '        nonReentrant whenNotPaused\n    {\n        uint256 n = recipients.length;\n        if (n == 0) revert NoRecipients();\n        if (amount == 0) revert ZeroAmount(0);\n        uint256 total = amount * n;\n        if (msg.value != total)',
    to: '        nonReentrant\n    {\n        uint256 n = recipients.length;\n        if (n == 0) revert NoRecipients();\n        if (amount == 0) revert ZeroAmount(0);\n        uint256 total = amount * n;\n        if (msg.value != total)' },
  { file: 'OysBioMultiSenderV2.sol', suite: 'test/Governance.t.sol', name: 'pause ignored by the custom token disperse',
    from: ') external nonReentrant whenNotPaused {', to: ') external nonReentrant {' },
  { file: 'OysBioMultiSenderV2.sol', suite: 'test/Governance.t.sol', name: 'guardian may unpause',
    from: '    function unpause() external onlyAdmin {', to: '    function unpause() external {\n        if (msg.sender != guardian && msg.sender != admin) revert NotAdmin(msg.sender);' },
  { file: 'OysBioMultiSenderV2.sol', suite: 'test/Governance.t.sol', name: 'anyone may pause',
    from: '        if (msg.sender != guardian && msg.sender != admin) revert NotGuardian(msg.sender);\n        paused = true;', to: '        paused = true;' },
  { file: 'OysBioMultiSenderV2.sol', suite: 'test/Governance.t.sol', name: 'guardian may hand over the admin role',
    from: '    function transferAdmin(address newAdmin) external onlyAdmin {', to: '    function transferAdmin(address newAdmin) external {' },
  { file: 'OysBioTimelock.sol', suite: 'test/Governance.t.sol', name: 'extra cancellers not granted',
    from: '            _grantRole(CANCELLER_ROLE, cancellers[i]);', to: '            cancellers[i];' },
  { file: 'OysBioTimelock.sol', suite: 'test/Governance.t.sol', name: 'cancellers made proposers',
    from: '            _grantRole(CANCELLER_ROLE, cancellers[i]);', to: '            _grantRole(CANCELLER_ROLE, cancellers[i]);\n            _grantRole(PROPOSER_ROLE, cancellers[i]);' },
];

const originals = new Map();
for (const m of MUTANTS) if (!originals.has(m.file)) originals.set(m.file, fs.readFileSync(path.join(SRC, m.file), 'utf8'));
const hashes = new Map([...originals].map(([f, s]) => [f, sha(s)]));

const env = { ...process.env, FOUNDRY_FUZZ_RUNS: '1000', FOUNDRY_INVARIANT_RUNS: '64', FOUNDRY_INVARIANT_DEPTH: '32' };
const results = [];
// node mutation.mjs [Contract.sol ...]: only the mutants of the named source files (all when none is named)
const only = process.argv.slice(2);
try {
  for (const m of MUTANTS) {
    if (only.length && !only.includes(m.file)) continue;
    const file = path.join(SRC, m.file);
    const orig = originals.get(m.file);
    const mutated = m.from instanceof RegExp ? orig.replace(m.from, m.to) : m.all ? orig.split(m.from).join(m.to) : orig.replace(m.from, m.to);
    if (mutated === orig) throw new Error(`mutant "${m.name}" did not apply`);
    fs.writeFileSync(file, mutated);
    const t0 = Date.now();
    const r = spawnSync('forge', ['test', '--match-path', m.suite, '--json'], { cwd: HERE, env, encoding: 'utf8', maxBuffer: 64 << 20 });
    fs.writeFileSync(file, orig);
    let report = null;
    try {
      report = JSON.parse(r.stdout.slice(r.stdout.indexOf('{')));
    } catch {}
    const compileError = !report;
    const failed = compileError ? [] : Object.values(report).flatMap((suite) =>
      Object.entries(suite.test_results || {}).filter(([, t]) => t.status !== 'Success').map(([name]) => name.replace(/\(.*$/, '')));
    const killed = r.status !== 0 && !compileError && failed.length > 0;
    results.push({ mutant: m.name, contract: m.file, killed, killedBy: failed, compileError, seconds: Math.round((Date.now() - t0) / 1000) });
    console.log(`${killed ? 'KILLED  ' : compileError ? 'COMPILE ' : 'SURVIVED'} ${m.file}: ${m.name}${failed.length ? '  <- ' + failed.join(', ') : ''}`);
  }
} finally {
  for (const [f, s] of originals) fs.writeFileSync(path.join(SRC, f), s);
}
for (const [f, h] of hashes) {
  if (sha(fs.readFileSync(path.join(SRC, f), 'utf8')) !== h) throw new Error(`${f} was not restored`);
}
const killed = results.filter((r) => r.killed).length;
console.log(`\n${killed} of ${results.length} mutants killed; sources restored (SHA-256 checked).`);
fs.mkdirSync(path.join(HERE, '..', 'results'), { recursive: true });
fs.writeFileSync(path.join(HERE, '..', 'results', 'foundry-mutation.json'), JSON.stringify({ date: new Date().toISOString(), sources: Object.fromEntries(hashes), results }, null, 2) + '\n');
if (killed !== results.length) process.exitCode = 1;
