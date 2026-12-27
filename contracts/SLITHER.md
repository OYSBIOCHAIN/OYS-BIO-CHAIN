# Slither

[Slither](https://github.com/crytic/slither) is a free tool that reads Solidity code and reports patterns that are known to
cause problems. This page says what we ran, what it reported and why each remaining result is there, so that anyone who runs
it on this code can compare.

Every result was read against the code. None of them is a problem that can be used against these contracts. That review was
made by the OysBio team itself, not by an outside party.

## What was run

- Slither 0.11.6 with all 101 detectors. None is switched off.
- solc 0.8.38, optimizer on with 200 runs, EVM version `paris`: the settings the contracts are built with.
- All 35 Solidity files in `contracts/src`, each on its own.
- Left out: OpenZeppelin 5.6.1 and 5.4.0, which our contracts import, and the unmodified third-party code in
  `contracts/vendor`.
- Last run: 28 December 2026.

## What it reported

| Impact (as rated by Slither) | Results |
| --- | --- |
| High | 13 |
| Medium | 45 |
| Low | 102 |
| Informational | 69 |
| Optimization | 6 |
| Total | 235 |

One of the Medium results (`incorrect-equality` in `OysBioRelease._take`) appears in some runs of Slither and not in others, so a
run shows 234 or 235.

[`slither/triage.json`](slither/triage.json) lists all 235, each with the code it points at, a verdict and a reason. There
are three verdicts:

- `no-harm`: the pattern is there, but what the detector warns of cannot happen.
- `intended`: the code does what is reported, on purpose.
- `style`: readability or gas only.

### High

| Detector | Results | Why it is there |
| --- | --- | --- |
| `arbitrary-send-eth` | 6 | The contract pays out coins. The receiver is the caller, an address fixed at creation, an approved address, or named by the miner, or chosen by the owner of the vault. |
| `reentrancy-eth` | 4 | The only value written after the call is the lock itself. While it is set, a call back in is refused. |
| `reentrancy-balance` | 2 | The balance is read before and after a swap on purpose, to measure what arrived. The function is locked against a call back in. |
| `unchecked-transfer` | 1 | The token is the wrapped coin, whose transfer succeeds or reverts and never returns `false`. |

### Medium

| Detector | Results | Why it is there |
| --- | --- | --- |
| `incorrect-equality` | 26 | Comparisons with zero that skip an empty payment, and comparisons of day numbers, epochs or kinds. Sending coins to the contract cannot hold any of them at one value to somebody's gain. |
| `uninitialized-local` | 11 | Counters and sums that start at zero, the default in Solidity. |
| `divide-before-multiply` | 6 | Rounding by a tiny amount, always to the safe side. |
| `unused-return` | 2 | A second or third return value that is not needed. |

### Low, Informational and Optimization

| Detector | Results | Why it is there |
| --- | --- | --- |
| `timestamp` | 67 | Lock times, release dates and deadlines of hours to years. A block time can be moved by seconds only. |
| `low-level-calls` | 21 | The usual way to send the coin. Every result is checked. |
| `assembly` | 20 | Short blocks, mostly payments that ignore what the receiver answers so that it cannot use up the gas. |
| `costly-loop` | 16 | Batches with a limited length, or paid for by the caller who chose the length. |
| `missing-zero-check` | 14 | The zero address has a meaning there: it takes an offer back or switches a feature off. |
| `reentrancy-events` | 13 | Only the order of log entries could differ. |
| `cyclomatic-complexity` | 10 | Functions with many checks in a row. |
| `immutable-states` | 6 | Values kept in storage so that a genesis block can set them. |
| `calls-loop` | 5 | One payment per receiver in a batch. |
| `reentrancy-benign` | 3 | A credit written for a receiver who refused the coins. The functions are locked. |
| `naming-convention` | 2 | Names fixed by an interface. |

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
