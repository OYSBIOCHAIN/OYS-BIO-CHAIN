// Mutation testing of the three Mainnet programs (audit revision 7.8): each mutant breaks one security
// property on purpose (replay, lock, pool apart from stakes, roles, caps, order of state changes); the
// Foundry suites, including the attack tests, must fail for every one. Sources are restored and checked.
//   node mutation-programs.mjs        (from contracts/foundry)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, '..', 'src');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const MINING = 'test/{Mining,ProgramsAttack}.t.sol';
const STAKING = 'test/{Staking,ProgramsAttack}.t.sol';
const HOLDER = 'test/{HolderStaking,ProgramsAttack}.t.sol';
const H = 'OysBioHolderStaking.sol';
const M = 'OysBioMining.sol';
const V = 'OysBioValidatorStaking.sol';
const MUTANTS = [
  // Stake & earn
  { file: H, suite: HOLDER, name: 'unstake before the lock ends', from: '        if (block.timestamp < p.lockUntil) revert Locked(p.lockUntil);\n', to: '\n' },
  { file: H, suite: HOLDER, name: 'stakes counted as reward pool', from: '        return address(this).balance - totalStaked;', to: '        return address(this).balance;' },
  { file: H, suite: HOLDER, name: 'rewards paid beyond the pool', from: '        pay = p.owed < pool ? p.owed : pool;', to: '        pay = p.owed;' },
  { file: H, suite: HOLDER, name: 'admin withdraws booked rewards', from: '        uint256 free = pool > totalOwed ? pool - totalOwed : 0;', to: '        uint256 free = pool;' },
  { file: H, suite: HOLDER, name: 'guardian (anyone) can unpause', from: '    function unpause() external onlyAdmin {', to: '    function unpause() external {' },
  { file: H, suite: HOLDER, name: 'pause does not stop new stakes', from: '        if (paused) revert EnforcedPause();\n', to: '\n' },
  { file: H, suite: HOLDER, name: 'unstake takes rewards after removing the stake (the bug fixed in review)',
    from: '        uint256 paid = _takeRewards(msg.sender, id, p);\n        amount = p.amount;\n        p.amount = 0;\n        p.closed = true;\n        totalStaked -= amount;\n',
    to: '        amount = p.amount;\n        p.amount = 0;\n        p.closed = true;\n        totalStaked -= amount;\n        uint256 paid = _takeRewards(msg.sender, id, p);\n' },
  { file: H, suite: HOLDER, name: 'an open position slot is reused', from: '            if (list[i].closed && list[i].owed == 0) {', to: '            if (list[i].owed == 0) {' },
  { file: H, suite: HOLDER, name: 'program ended without notice', from: 'if (end != 0 && (end < block.timestamp + MIN_END_NOTICE || end < maxLockUntil)) revert BadConfig("end");', to: 'if (end != 0 && end < maxLockUntil) revert BadConfig("end");' },
  { file: H, suite: HOLDER, name: 'rate rounded up', from: '        return (uint256(p.amount) * p.aprBps * (end - p.lastAccrual)) / (10_000 * YEAR);', to: '        return (uint256(p.amount) * p.aprBps * (end - p.lastAccrual) + 10_000 * YEAR - 1) / (10_000 * YEAR);' },
  // Mining
  { file: M, suite: MINING, name: 'replay check removed', from: '        if (_usedIn[digest] != 0) revert AlreadySubmitted(digest);\n', to: '\n' },
  { file: M, suite: MINING, name: 'replay records of the previous epoch deleted too early', from: '            if (_usedIn[d] >= cur) return;', to: '            if (_usedIn[d] > cur) return;' },
  { file: M, suite: MINING, name: 'old epochs accepted', from: '        if (e != cur && e + 1 != cur) revert StaleEpoch(e, cur);', to: '        if (e > cur) revert StaleEpoch(e, cur);' },
  { file: M, suite: MINING, name: 'difficulty not checked', from: '        if (uint256(digest) > target) revert AboveTarget(digest, target);\n', to: '\n' },
  { file: M, suite: MINING, name: 'pool withdrawn while mining runs', from: '        if (!paused && block.number < endBlock()) revert NotPaused();\n', to: '\n' },
  { file: M, suite: MINING, name: 'round cap removed', from: '        if (weight > room) revert EpochFull(cur);\n', to: '\n' },
  { file: M, suite: MINING, name: 'relay fee paid on top of the reward', from: '        paid = reward - fee;', to: '        paid = reward;' },
  { file: M, suite: MINING, name: 'anyone sets a booster', from: '        if (msg.sender != booster) revert NotBooster(msg.sender);\n', to: '\n' },
  { file: M, suite: MINING, name: 'mining before the start block', from: '        if (block.number < startBlock) revert NotStarted(startBlock);\n        return (block.number - startBlock) / epochBlocks;', to: '        return block.number < startBlock ? 0 : (block.number - startBlock) / epochBlocks;' },
  { file: M, suite: MINING, name: 'free daily limit removed', from: '            if (used + reward > freeDailyCap) revert DailyLimit(beneficiary, freeDailyCap);\n', to: '\n' },
  { file: M, suite: MINING, name: 'free day never starts again', from: '            uint256 used = f.day == day ? f.amount : 0;', to: '            uint256 used = f.amount;' },
  { file: M, suite: MINING, name: 'booster holders limited too', from: '        if (boost == ONE && freeDailyCap != 0) {', to: '        if (freeDailyCap != 0) {' },
  // Validator staking
  { file: V, suite: STAKING, name: 'stakes counted as reward pool', from: '        return address(this).balance - totalLocked;', to: '        return address(this).balance;' },
  { file: V, suite: STAKING, name: 'exit before the lock ends', from: '        if (v.status != Status.Pending && block.timestamp < v.lockUntil) revert StillLocked(v.lockUntil);\n', to: '\n' },
  { file: V, suite: STAKING, name: 'withdraw before unbonding ends', from: '        if (block.timestamp < v.unlockAt) revert StillLocked(v.unlockAt);\n', to: '\n' },
  { file: V, suite: STAKING, name: 'anyone activates', from: '    function activate(address operator) external onlyRegistrar {', to: '    function activate(address operator) external {' },
  { file: V, suite: STAKING, name: 'jailed validator keeps earning', from: '        if (v.status != Status.Active || block.timestamp <= v.lastAccrual) return 0;', to: '        if (v.status == Status.None || block.timestamp <= v.lastAccrual) return 0;' },
  { file: V, suite: STAKING, name: 'reward cap ignored', from: '        return stake < rewardCap ? stake : rewardCap;', to: '        return stake;' },
  { file: V, suite: STAKING, name: 'pool withdrawal reaches the stakes', from: '        if (amount > pool) revert AmountTooHigh(amount, pool);\n', to: '\n' },
  { file: V, suite: STAKING, name: 'relock to a shorter lock', from: '        if (until < v.lockUntil) revert ShorterLock(until, v.lockUntil);\n', to: '\n' },
];

const originals = new Map();
for (const m of MUTANTS) if (!originals.has(m.file)) originals.set(m.file, fs.readFileSync(path.join(SRC, m.file), 'utf8'));
const hashes = new Map([...originals].map(([f, s]) => [f, sha(s)]));
const env = { ...process.env, FOUNDRY_FUZZ_RUNS: '500', FOUNDRY_INVARIANT_RUNS: '64', FOUNDRY_INVARIANT_DEPTH: '32' };
const results = [];
try {
  for (const m of MUTANTS) {
    const file = path.join(SRC, m.file);
    const orig = originals.get(m.file);
    const mutated = orig.replace(m.from, m.to);
    if (mutated === orig) throw new Error(`mutant "${m.name}" did not apply`);
    fs.writeFileSync(file, mutated);
    const t0 = Date.now();
    const r = spawnSync('forge', ['test', '--match-path', m.suite, '--json'], { cwd: HERE, env, encoding: 'utf8', maxBuffer: 64 << 20 });
    fs.writeFileSync(file, orig);
    let report = null;
    try { report = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'))); } catch {}
    const compileError = !report;
    const failed = compileError ? [] : Object.values(report).flatMap((suite) =>
      Object.entries(suite.test_results || {}).filter(([, t]) => t.status !== 'Success').map(([name]) => name.replace(/\(.*$/, '')));
    const killed = r.status !== 0 && !compileError && failed.length > 0;
    results.push({ mutant: m.name, contract: m.file, killed, killedBy: failed, compileError, seconds: Math.round((Date.now() - t0) / 1000) });
    console.log(`${killed ? 'KILLED  ' : compileError ? 'COMPILE ' : 'SURVIVED'} ${m.file}: ${m.name}${failed.length ? '  <- ' + failed.slice(0, 4).join(', ') : ''}`);
  }
} finally {
  for (const [f, s] of originals) fs.writeFileSync(path.join(SRC, f), s);
}
for (const [f, h] of hashes) if (sha(fs.readFileSync(path.join(SRC, f), 'utf8')) !== h) throw new Error(`${f} was not restored`);
const killed = results.filter((r) => r.killed).length;
console.log(`\n${killed} of ${results.length} mutants killed; sources restored (SHA-256 checked).`);
fs.writeFileSync(path.join(HERE, '..', 'results', 'foundry-mutation-programs.json'), JSON.stringify({ date: new Date().toISOString(), sources: Object.fromEntries(hashes), results }, null, 2) + '\n');
if (killed !== results.length) process.exitCode = 1;
