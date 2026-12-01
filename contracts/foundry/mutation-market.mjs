// Mutation test of OysBioNFTMarket: each mutant is a small deliberate bug; the Foundry suite test/NFTMarket.t.sol must
// fail for every one of them. Sources are restored afterwards and checked by SHA-256.
//   cd contracts/foundry && node mutation-market.mjs
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.join(HERE, '..', 'src', 'OysBioNFTMarket.sol');
const SUITE = 'test/NFTMarket.t.sol';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

const MUTANTS = [
  ['delivery check removed (a fake collection gets paid)', '        if (nft.ownerOf(tokenId) != msg.sender) revert NotDelivered();\n', '\n'],
  ['reentrancy guard removed from buy', 'function buy(address collection, uint256 tokenId) external payable nonReentrant {', 'function buy(address collection, uint256 tokenId) external payable {'],
  ['royalty above 10% honoured', 'return (r, a > cap ? cap : a);', 'return (r, a);'],
  ['fee above 5% accepted by setFee', '        if (recipient == address(0)) revert ZeroAddress();\n        if (bps > MAX_FEE_BPS) revert FeeTooHigh();\n        feeRecipient = recipient;', '        if (recipient == address(0)) revert ZeroAddress();\n        feeRecipient = recipient;'],
  ['anyone can pause', 'function setPaused(bool p) external onlyAdmin {', 'function setPaused(bool p) external {'],
  ['overpayment accepted and kept', 'if (msg.value != l.price) revert WrongPayment();', 'if (msg.value < l.price) revert WrongPayment();'],
  ['expired listing still sells', '        if (l.expires != 0 && block.timestamp >= l.expires) revert Expired();\n        IERC721 nft', '        IERC721 nft'],
  ['stale listing (NFT moved) still sells', '        if (nft.ownerOf(tokenId) != l.seller) revert Stale();\n', '\n'],
  ['an approval for the whole collection accepted (old listings come back to life)', '        if (nft.getApproved(tokenId) != address(this)) revert NotApproved();\n', '        if (nft.getApproved(tokenId) != address(this) && !nft.isApprovedForAll(l.seller, address(this))) revert NotApproved();\n'],
  ['isLive says yes without the per-NFT approval', '            return a == address(this);\n', '            return a == address(this) || true;\n'],
  ['someone else can list your NFT', '        if (IERC721(collection).ownerOf(tokenId) != msg.sender) revert NotOwner();\n        listings[collection][tokenId] = Listing', '        listings[collection][tokenId] = Listing'],
  ['creator selling pays royalty to themselves', '        if (royaltyTo == l.seller) royalty = 0; // a creator selling their own NFT pays no royalty to themselves\n', '\n'],
  ['refused payment lost instead of credited', '            credits[to] += amount;\n            emit Credited(to, amount);\n', '            emit Credited(to, amount);\n'],
  ['credit not cleared before withdrawing', '        credits[msg.sender] = 0;\n', '\n'],
  ['anyone can cancel a listing', '        if (msg.sender != l.seller && IERC721(collection).ownerOf(tokenId) != msg.sender) revert NotOwner();\n', '\n'],
  ['listing allowed while paused', '    function list(address collection, uint256 tokenId, uint256 price, uint64 expires) external {\n        if (paused) revert IsPaused();\n', '    function list(address collection, uint256 tokenId, uint256 price, uint64 expires) external {\n'],
  ['anyone can become admin', '        if (msg.sender != pendingAdmin || msg.sender == address(0)) revert NotAdmin();', '        if (msg.sender == address(0)) revert NotAdmin();'],
  ['fee taken at the maximum instead of the set rate', 'uint256 fee = (price * feeBps) / 10_000;', 'uint256 fee = (price * MAX_FEE_BPS) / 10_000;'],
  ['seller paid without the royalty taken out', 'uint256 toSeller = price - fee - royalty;', 'uint256 toSeller = price - fee;'],
];

const orig = fs.readFileSync(FILE, 'utf8');
const hash = sha(orig);
const env = { ...process.env, FOUNDRY_FUZZ_RUNS: '500' };
const results = [];
try {
  for (const [name, from, to] of MUTANTS) {
    if (orig.split(from).length !== 2) throw new Error(`mutant "${name}" does not apply`);
    fs.writeFileSync(FILE, orig.replace(from, to));
    const t0 = Date.now();
    const r = spawnSync('forge', ['test', '--match-path', SUITE, '--json'], { cwd: HERE, env, encoding: 'utf8', maxBuffer: 64 << 20 });
    fs.writeFileSync(FILE, orig);
    let report = null;
    try { report = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'))); } catch {}
    const compileError = !report;
    const failed = compileError ? [] : Object.values(report).flatMap((s) => Object.entries(s.test_results || {}).filter(([, t]) => t.status !== 'Success').map(([n]) => n.replace(/\(.*$/, '')));
    const killed = r.status !== 0 && !compileError && failed.length > 0;
    results.push({ mutant: name, killed, killedBy: failed, compileError, seconds: Math.round((Date.now() - t0) / 1000) });
    console.log(`${killed ? 'KILLED  ' : compileError ? 'COMPILE ' : 'SURVIVED'} ${name}${failed.length ? '  <- ' + failed.join(', ') : ''}`);
  }
} finally {
  fs.writeFileSync(FILE, orig);
}
if (sha(fs.readFileSync(FILE, 'utf8')) !== hash) throw new Error('source not restored');
const killed = results.filter((r) => r.killed).length;
console.log(`\n${killed} of ${results.length} mutants killed; source restored (SHA-256 checked).`);
fs.mkdirSync(path.join(HERE, '..', 'results'), { recursive: true });
fs.writeFileSync(path.join(HERE, '..', 'results', 'foundry-mutation-market.json'), JSON.stringify({ date: new Date().toISOString(), source: hash, results }, null, 2) + '\n');
if (killed !== results.length) process.exitCode = 1;
