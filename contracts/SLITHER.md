# Slither

[Slither](https://github.com/crytic/slither) is a free tool that reads Solidity code and reports patterns that are known to
cause problems. This page says what we ran, what it reported and why each remaining result is there, so that anyone who runs
it on this code can compare.

Every result was read against the code. None of them is a problem that can be used against these contracts. That review was
made by the OysBio team itself, not by an outside party.

## What was run

- Slither 0.11.6 with all 101 detectors. None is switched off.
- solc 0.8.38, optimizer on with 200 runs, EVM version `paris`: the settings the contracts are built with.
- All 41 Solidity files in `contracts/src`, each on its own.
- Left out: OpenZeppelin 5.6.1 and 5.4.0, which our contracts import, and the unmodified third-party code in
  `contracts/vendor`.
- Last run: 2 January 2027.

## What it reported

| Impact (as rated by Slither) | Results |
| --- | --- |
| High | 22 |
| Medium | 52 |
| Low | 128 |
| Informational | 79 |
| Optimization | 6 |
| Total | 287 |

One of the Medium results (`incorrect-equality` in `OysBioRelease._take`) appears in some runs of Slither and not in others, so a
run shows 286 or 287.

[`slither/triage.json`](slither/triage.json) lists all 287, each with the code it points at, a verdict and a reason. There
are three verdicts:

- `no-harm`: the pattern is there, but what the detector warns of cannot happen.
- `intended`: the code does what is reported, on purpose.
- `style`: readability or gas only.

### High

| Detector | Results | Why it is there |
| --- | --- | --- |
| `arbitrary-send-eth` | 9 | The contract pays out coins. The receiver is the caller, an address fixed at creation or named by the timelock, an approved address, or named by the miner, or chosen by the owner of the vault. |
| `reentrancy-eth` | 10 | What is written after the call is the lock itself, or the step of the GHAI share from owed to sent. The functions are locked: a call back in is refused. |
| `reentrancy-balance` | 2 | The balance is read before and after a swap on purpose, to measure what arrived. The function is locked against a call back in. |
| `unchecked-transfer` | 1 | The token is the wrapped coin, whose transfer succeeds or reverts and never returns `false`. |

### Medium

| Detector | Results | Why it is there |
| --- | --- | --- |
| `incorrect-equality` | 29 | Comparisons with zero that skip an empty payment, and comparisons of day numbers, epochs, kinds or a hash with the root of a list. Sending coins to the contract cannot hold any of them at one value to somebody's gain. |
| `uninitialized-local` | 11 | Counters and sums that start at zero, the default in Solidity. |
| `divide-before-multiply` | 6 | Rounding by a tiny amount, always to the safe side. |
| `unused-return` | 6 | A return value that is not needed. In one place only whether the other contract answers matters. |

### Low, Informational and Optimization

| Detector | Results | Why it is there |
| --- | --- | --- |
| `timestamp` | 81 | Lock times, release dates and deadlines of hours to years. A block time can be moved by seconds only. |
| `low-level-calls` | 25 | The usual way to send the coin. Every result is checked. |
| `assembly` | 21 | Short blocks, mostly payments that ignore what the receiver answers so that it cannot use up the gas. |
| `costly-loop` | 16 | Batches with a limited length, or paid for by the caller who chose the length. |
| `missing-zero-check` | 16 | The zero address has a meaning there: it takes an offer back or switches a feature off. |
| `reentrancy-events` | 13 | Only the order of log entries could differ. |
| `reentrancy-benign` | 10 | A credit written for a receiver who refused the coins, or the count of what the GHAI pool or the mining pool took. The functions are locked. |
| `cyclomatic-complexity` | 10 | Functions with many checks in a row. |
| `immutable-states` | 6 | Values kept in storage so that a genesis block can set them. |
| `calls-loop` | 8 | One payment per receiver in a batch, one read per season of the airdrop, and the view of the GHAI pool that asks each paying contract for its share. |
| `unindexed-event-address` | 3 | Events that the admin causes a few times at most. |
| `naming-convention` | 2 | Names fixed by an interface. |
| `dead-code` | 1 | A shared function that the contracts built on it use. |
| `unimplemented-functions` | 1 | An abstract contract on purpose. |

A contract that is already on a chain keeps its source exactly as it was verified. That is why harmless results in such a
contract are explained here instead of being edited away.

## Run it yourself

On Linux x86-64 with Python 3.11 or newer, from the root of the repository:

```sh
python3 -m venv venv && . venv/bin/activate
pip install --require-hashes -r contracts/slither/requirements.txt
python3 contracts/slither/run.py
```

The first run downloads the compiler and OpenZeppelin and checks their SHA-256 against
[`slither/pins.json`](slither/pins.json). To see the plain output of Slither for one contract afterwards:

```sh
cd contracts && slither src/OysBioFeeVault.sol
```

## The check on every change

The [Slither workflow](../.github/workflows/slither.yml) runs the same command on every push to `main` and on every pull request. It fails when:

- there is a result without an entry in `triage.json`, or an entry without a result (except the one above, marked `sometimes`);
- the code of a function that an entry points at has changed. For High and Medium results, any change in that contract counts;
- a source file cannot be analysed;
- a source contains a `slither-disable` comment.

Moved lines and changed comments do not matter. `python3 contracts/slither/run.py --self-test` adds a contract with a known bug to a
scratch copy, removes a lock from another one, and confirms that the check fails both times.

## What this does not show

- Slither finds known patterns. It does not know what a contract is meant to do, so it misses mistakes in the logic, in the
  economics or in how contracts work together.
- A clean result is not a proof that a contract is safe, and it does not replace an audit by an outside firm. The contracts
  have been audited internally; an external audit will be commissioned once funding is available.
- This page covers the sources in `contracts/src` only.

To report a problem, see [SECURITY.md](../SECURITY.md).
