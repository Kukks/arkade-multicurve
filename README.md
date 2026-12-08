# Three signature schemes, one Arkade coin

A mutinynet demo of Arkade Script's `checkSigFromStack` checking three kinds of key in one contract: Schnorr on
secp256k1 (the scheme Taproot uses), ECDSA on secp256k1 (Bitcoin's scheme before Taproot) and ECDSA on P-256
(phones, security keys and passkeys).

**Live:** <https://kukks.github.io/arkade-multicurve/> shows the contract beside its compiled opcodes, a recorded run
with explorer links, and a vault you can fund and spend from your browser.

| Key          | Scheme               | Bytes the script holds              |
| ------------ | -------------------- | ----------------------------------- |
| `schnorrKey` | Schnorr on secp256k1 | 32-byte x-only key                  |
| `ecdsaKey`   | ECDSA on secp256k1   | `10`, then a 33-byte compressed key |
| `p256Key`    | ECDSA on P-256       | `11`, then a 33-byte compressed key |

The contract is **CrossCurveVault**, in [`contracts/cross_curve_vault.ark`](contracts/cross_curve_vault.ark). Any
two of the three keys move the coin, with one function per pair. Both signatures cover this coin's outpoint and the
script its first output pays.

## The story

### 1. The coin the person sends

```mermaid
flowchart LR
  person["the person<br/>any amount"] --> fund["fund<br/>1 in → 1 out"]
  fund --> coin["CrossCurveVault coin<br/>schnorrKey, ecdsaKey, p256Key"]
```

The person pays the vault's Arkade address from any mutinynet wallet.

### 2. The direct send beside the continuation

```mermaid
flowchart LR
  sender["sender"] --> direct["direct send<br/>to the CrossCurveVault address"]
  direct --> second["second coin<br/>same address, moved on its own"]
  vault["CrossCurveVault coin"] --> pair["schnorrAndEcdsa()<br/>schnorrAndP256()<br/>ecdsaAndP256()"]
  pair --> dest["outputs[0]<br/>the destination both keys signed<br/>value >= the coin"]
```

A direct send makes a second coin at the same address, and since every function except `recover()` requires
`tx.numInputs == 1`, each coin moves on its own. A pair function pays whatever destination its two signatures name:
back into the vault or any Arkade address.

### 3. The rejected transaction

```mermaid
flowchart LR
  coin["CrossCurveVault coin"] --> tx["rejected: schnorrAndP256()<br/>both keys signed for destination A<br/>require(checkSigFromStack(schnorrSig, schnorrKey, message))"]
  tx --> out["outputs[0]<br/>destination B"]
```

`spendMessage()` hashes the script `outputs[0]` really pays, so signatures made for destination A fail the first
`checkSigFromStack`, and the operator refuses the transaction. `scripts/e2e.ts` sends exactly this transaction and
requires the refusal.

### 4. Who signs, who can build

```mermaid
flowchart LR
  signs["who signs<br/>two of schnorrKey, ecdsaKey, p256Key, over this coin and its destination<br/>schnorrKey alone on recover(), after operatorExitDelay"]
  builds["who can build<br/>the operator and its function-tweaked VM key,<br/>for the three pair functions"]
```

A `require` is not authorization: it checks the transaction, not who may move the coins. Here the authorization is
the `checkSigFromStack` requires. The pair signatures name the coin and its destination, so the operator can build
and co-sign but can't pick another destination.

**Enforced:** one input per spend; `outputs[0]` keeps at least the coin's value; a pair spend needs two different
keys' signatures over the outpoint and `outputs[0]`'s script; `recover()` needs `schnorrKey` after
`operatorExitDelay`.
**Not claimed:** operator liveness, and any output after the first, which the script does not pin.

## How it works

- `checkSigFromStack(sig, key, message)` picks the scheme from the key: 32 bytes is Schnorr, `10` plus 33 bytes is
  ECDSA on secp256k1, `11` plus 33 bytes is ECDSA on P-256. Signatures are 64-byte `r‖s`, ECDSA ones low-S, and the
  message is a 32-byte digest the VM does not hash again.
- The pair message is `sha256(txid ‖ vout ‖ program ‖ version)`. The page and `scripts/e2e.ts` build the transaction
  first, read the outpoint its input spends, sign, then send.
- WebCrypto hashes what it signs, so the P-256 signer is handed the preimage.
- The page compiles the `.ark` file in the browser with the Arkade compiler and puts each source line beside its
  opcodes using the compiler's source map.
- A spend's Arkade Script and witness are decoded from its ARK OP_RETURN output, as the operator's indexer returns it.

## Trust notes

- The operator co-signs every path except `recover()`. It can refuse to, but it can't redirect a pair spend.
- Keys live in this browser and are for mutinynet only: the two secp256k1 secrets in localStorage, `p256Key` as a
  non-extractable WebCrypto key in IndexedDB. Clearing the site's data deletes them, and with them the only way to
  move coins still in the vault.
- `ecdsaKey` is the kind of key a pre-Taproot Bitcoin wallet holds, but here it signs SHA-256 of the spend message,
  not a `signmessage` payload, so a wallet's signature won't verify as is.

## Run it

```bash
npm ci
npm test         # contracts compile, signers verify, opcode rows, destinations
npm run dev      # http://localhost:5173/arkade-multicurve/
npm run compile  # after editing a .ark file, regenerates contracts/*.json
SPIKE_ENV=/path/to/.env npm run e2e  # live mutinynet run; the .env holds SPIKE_SECRET=<hex key of a funded wallet>
```

Built with `@arkade-os/sdk` 0.5.21 and `@arkade-os/compiler` 0.2.0.
