# Fynd Swidge for WDK

<a href="https://docs.wdk.tether.io/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/built-with-wdk-dark.svg">
    <img alt="Built with WDK" src="assets/built-with-wdk-light.svg" width="140" height="32">
  </picture>
</a>

A [WDK](https://docs.wdk.tether.io/) Swidge module for same-chain, exact-input swaps routed by [Fynd](https://github.com/propeller-heads/fynd), the PropellerHeads DEX aggregator. Use the hosted Fynd API or point the module at your own Fynd server. Fynd supplies routes and calldata; WDK handles approvals, signing, broadcast and transaction lookup.

It implements `ISwidgeProtocol` from `@tetherto/wdk-wallet` `^1.0.0-beta.23`, tested with `@tetherto/wdk` `1.0.0-beta.19` and `@tetherto/wdk-wallet-evm` `1.0.0-beta.21`.

## Supported chains

Matches the [hosted API's chain list](https://github.com/propeller-heads/fynd/blob/main/docs/get-started/hosted-api.md#supported-chains) as of October 13, 2026. New chains require a module release.

| Chain | ID | API slug | Native token |
| --- | ---: | --- | --- |
| Ethereum | 1 | `ethereum` | ETH |
| Base | 8453 | `base` | ETH |
| Arbitrum | 42161 | `arbitrum` | ETH |
| BNB Smart Chain | 56 | `bsc` | BNB |
| Polygon | 137 | `polygon` | POL |
| Unichain | 130 | `unichain` | ETH |
| Robinhood Chain | 4663 | `robinhood` | ETH |

`getSupportedTokens()` lists the tokens Fynd tracks on the configured chain: quality 100, zero transfer tax, plus the native token.

## Settlement through the Tycho router

Swaps built from Fynd quotes must settle through the Tycho router for their chain, with its fees intact, as the [Fynd License](https://github.com/propeller-heads/fynd/blob/main/LICENSE.md) requires. By default, this module accepts only the chain's pinned Tycho router. With `jitRouter: true`, it also accepts the Fynd InBlock router on Ethereum. It approves and sends to the validated quote's `transaction.to`, never `/info`'s `to_address`, and rejects any other destination.

### Fynd InBlock on Ethereum

Set `jitRouter: true` to opt into [Fynd InBlock](https://github.com/propeller-heads/fynd/blob/main/docs/get-started/fynd-in-block-solver.md) on Ethereum (chain ID 1). Leave it out or set it to `false` for vanilla, Tycho-only mode. The option is ignored on other chains.

In JIT mode, a quote can target either the Tycho router or `FyndJITRouter` (`0x7e67f82476bb4bd4c5078F63e5a588dFD9CDD91E`). FyndJITRouter takes the same calldata and settles through Tycho. If a block builder stored a better route for the swap in the same block, that route runs; otherwise the quoted route runs as sent. A successful swap pays at least `toTokenAmountMin`. A token approved for one router needs a separate approval for the other.

**Hosted API:** ask the [Fynd team](https://t.me/tanay_j) to enroll your API key in InBlock. The gateway selects JIT per key and replaces caller-supplied `x-jit-router` headers; there is no per-request router switch. `jitRouter: true` permits JIT quotes locally but cannot enroll a key. Vanilla mode rejects a JIT-targeted quote with `UNSUPPORTED_ROUTER`; use a non-enrolled key for vanilla mode. Even an enrolled key can get Tycho quotes for small trades where extra gas outweighs the likely improvement.

**Self-hosted Fynd:** configure `JIT_ROUTER_ADDRESS` on the server. In Ethereum JIT mode the module sends `x-jit-router: true`; vanilla mode omits it. Without the server setting, Fynd still returns Tycho quotes.

FyndJITRouter adds about 28k gas over a direct Tycho call when the quoted route runs and about 68k when a builder replaces it. For JIT-targeted execution, the module sets the gas limit to a fresh RPC estimate of the signed transaction plus **41,000 gas**. Unused headroom is not charged. It does not inflate the reported expected network fee; a replacement can consume the headroom and cost more than that estimate. An out-of-gas replacement reverts the whole swap rather than falling back to the quoted route.

## Install

This alpha package is private and unpublished. With Node.js 22+ and pnpm 11:

```sh
pnpm install --frozen-lockfile
pnpm build
cp .env.example .env
```

## Configure

| Option | Default | Meaning |
| --- | --- | --- |
| `chainId` | required | Numeric ID from the table above. |
| `apiKey` | none | Raw `Authorization` value for the hosted API, without `Bearer`. |
| `baseUrl` | `https://fynd-api.propellerheads.xyz` | Hosted API, or your proxy in front of it. Requests go to `{baseUrl}/v1/{slug}`. |
| `selfHostedUrl` | none | Your own Fynd server. Requests go to `{selfHostedUrl}/v1`. Cannot be combined with `apiKey` or `baseUrl`. |
| `jitRouter` | `false` | Opt into FyndJITRouter on Ethereum; ignored on other chains. Hosted use also needs an enrolled API key; see [InBlock](#fynd-inblock-on-ethereum). |
| `quoteSender` | none | Nonzero address for quotes without an account. The account address takes precedence. |
| `deadlineSeconds` | `120` | How long a signed swap stays valid. The router rejects it after that. |
| `timeoutMs` | `10000` | Per request, including response bodies and the whole token list. |
| `approvalTimeoutMs` | `180000` | Confirmation deadline for each approval. |
| `maxNetworkFeeBps`, `maxProtocolFeeBps` | none | Execution caps, as `number` or `bigint`. See [fees](#fees-and-failures). |

Keep API keys on a backend or behind your own proxy. HTTPS is required except on localhost; URLs cannot contain credentials, queries or fragments. Requests are not retried.

Give WDK an ethers provider with `cacheTimeout: -1`, as in the example below. From an RPC URL string, WDK builds a provider that caches the pending nonce for 250 ms, so back-to-back transactions from one account can reuse a nonce and fail. This affects every WDK module, not only this one.

Configure WDK and the module for the same chain; the module cannot check the account's RPC network. Execution requires an ordinary, non-delegated EVM externally owned account (EOA) that can sign typed data. ERC-4337, paymasters, EIP-7702 and Permit2 are unsupported.

### Self-hosted Fynd

Run Fynd yourself with the [self-host quickstart](https://github.com/propeller-heads/fynd/tree/main/docs/get-started/quickstart), then set `selfHostedUrl` and leave out `apiKey`. One Fynd server serves one chain; it needs its own RPC node and a Tycho API key, and running it is subject to the Fynd License. Its underlying Tycho router must match the pinned router for the chain, or every quote is rejected. For Ethereum JIT mode, also configure `JIT_ROUTER_ADDRESS` as described above.

## Use

Fill `.env`, save this as `wallet.mjs` in the package directory, then run the commands below. The default action quotes. Execution spends funds and requires `MIN_AMOUNT_OUT`, in output-token base units. For status, set `SWAP_ID` to the returned hash.

```js
import WDK from '@tetherto/wdk'
import WalletManagerEvm from '@tetherto/wdk-wallet-evm'
import { JsonRpcProvider } from 'ethers'
import FyndSwidgeProtocol, { FyndExecutionError } from '@propellerheads/wdk-protocol-swidge-fynd'

const required = name => {
  if (!process.env[name]) throw new Error(`Set ${name}`)
  return process.env[name]
}
const chainId = Number(process.env.CHAIN_ID ?? '1')
const walletName = 'evm'
const fynd = process.env.FYND_SELF_HOSTED_URL
  ? { selfHostedUrl: process.env.FYND_SELF_HOSTED_URL }
  : { apiKey: required('FYND_API_KEY'), baseUrl: process.env.FYND_BASE_URL || undefined }
// No response cache, so each transaction reads a fresh nonce.
const provider = new JsonRpcProvider(required('RPC_URL'), chainId, { staticNetwork: true, cacheTimeout: -1 })
const wdk = new WDK(required('WDK_SEED_PHRASE'))
  .registerWallet(walletName, WalletManagerEvm, { provider, chainId })
  .registerProtocol(walletName, 'fynd', FyndSwidgeProtocol, {
    chainId, ...fynd, jitRouter: process.env.FYND_JIT_ROUTER === 'true'
  })

try {
  const account = await wdk.getAccount(walletName, 0)
  const protocol = account.getSwidgeProtocol('fynd')
  const action = process.env.ACTION ?? 'quote'
  if (action === 'status') {
    console.dir(await protocol.getSwidgeStatus(required('SWAP_ID')), { depth: null })
  } else {
    if (action !== 'quote' && action !== 'execute') throw new Error('Unknown ACTION')
    const options = {
      fromToken: required('FROM_TOKEN'), toToken: required('TO_TOKEN'),
      fromTokenAmount: BigInt(required('AMOUNT_IN')), slippage: 0.005,
      ...(process.env.RECIPIENT ? { recipient: process.env.RECIPIENT } : {})
    }
    if (action === 'quote') {
      console.dir(await protocol.quoteSwidge(options), { depth: null })
    } else {
      const caps = {
        ...(process.env.MAX_NETWORK_FEE_BPS ? { maxNetworkFeeBps: BigInt(process.env.MAX_NETWORK_FEE_BPS) } : {}),
        ...(process.env.MAX_PROTOCOL_FEE_BPS ? { maxProtocolFeeBps: BigInt(process.env.MAX_PROTOCOL_FEE_BPS) } : {})
      }
      const minAmountOut = BigInt(required('MIN_AMOUNT_OUT'))
      console.dir(await protocol.swidge({ ...options, minAmountOut }, caps), { depth: null })
    }
  }
} catch (error) {
  if (error instanceof FyndExecutionError) {
    console.error({ stage: error.stage, transactions: error.transactions,
      submissionUnknown: error.submissionUnknown })
  } else {
    console.error(error instanceof Error ? error.message : 'Operation failed')
  }
  process.exitCode = 1
} finally {
  wdk.dispose()
  provider.destroy()
}
```

```sh
ACTION=quote node --env-file=.env wallet.mjs
ACTION=execute node --env-file=.env wallet.mjs
ACTION=status node --env-file=.env wallet.mjs
```

Keep `.env` local. Production wallets should use their existing custody flow for signer material.

## API

| Method | Result |
| --- | --- |
| `quoteSwidge(options)` | Non-binding quote; checks the minimum and slippage without applying fee caps. |
| `swidge(options, config?)` | Approves if needed, requotes after approval, signs the swap deadline, broadcasts one swap and returns `id`, `hash`, `transactions` and quoted amounts and fees. |
| `getSwidgeStatus(id, options?)` | Looks up the original hash through a full or read-only account. |
| `getSupportedChains()` | The supported chains above. |
| `getSupportedTokens(options?)` | Tokens on the configured chain, from one consistent block. Another-chain hints return `[]`; `fromToken` leaves the list unchanged. |

Swap options require `fromToken`, `toToken` and `fromTokenAmount`. `swidge` also requires `minAmountOut`, a positive floor in output-token base units that you set independently of Fynd. Optional: `recipient` (the sender by default), `slippage` (default `0.005`, or 0.5%) and a matching `toChain`. Chain hints accept the numeric ID, decimal string or API slug.

Amounts are base-unit `bigint` values or safe integers. Native ETH, BNB and POL use `0x0000000000000000000000000000000000000000` or the all-`e` address; wrapped native tokens are ERC-20s. Exact-output, cross-chain and same-token swaps, `refundAddress`, fee-on-transfer and rebasing tokens are unsupported.

Quotes return net `toTokenAmount`, executable `toTokenAmountMin`, itemized `fees`, `networkFeeComplete` and an optional decimal `priceImpact`. Slippage checks use Fynd's reported output and rounding, not an independent market price; `minAmountOut` is the independent floor. Execution fetches a fresh quote.

Each executed swap carries zero-fee client parameters naming the sender, signed by the sender's account with EIP-712. That lets the router enforce `deadlineSeconds`: a swap mined after its deadline reverts instead of settling at a stale price. No client fee is charged.

Token discovery uses Fynd's experimental `/tokens` endpoint. A changed block or total during pagination, or an expired timeout, fails the call without partial results.

## Fees and failures

| Fynd cost | Swidge fee `type` | Token | `included` | Legacy `swap`/`quoteSwap` `fee` |
| --- | --- | --- | --- | --- |
| Router fee | `protocol` | Output token | `true`, already deducted from `toTokenAmount` | Added in (mixed units) |
| Network cost | `network` | Native token | `false` | Added in (mixed units) |

Same-chain swaps have no bridge fee, and the legacy `bridge`/`quoteBridge` helpers are unsupported. WDK's legacy `swap` helpers add both fees into one number in different tokens, so use Swidge's itemized fees. Positive slippage can increase the settled router fee.

`networkFeeComplete` is true only for a Tycho-targeted swap with an account, no pending approval and a successful WDK estimate on Ethereum, BNB Smart Chain or Polygon. On Base, Arbitrum, Unichain and Robinhood Chain the estimate misses the L1 data fee. JIT swaps always report `false`: the expected fee covers the quoted route, not a builder's replacement. They reject `maxNetworkFeeBps` with `FEE_ESTIMATE_UNAVAILABLE` rather than checking a cap against that partial estimate. WDK's separate `transactionMaxFee` checks the padded transaction's maximum cost. Without a WDK estimate, Fynd's gas × gas price is an indicative fallback; an omitted network fee means unknown cost, not zero.

Caps apply only to execution. The protocol cap compares the router fee with gross output. The network cap needs a complete estimate as above; it compares cost with the native input or an input-to-native valuation quote, and otherwise rejects before any write. Per-call caps override constructor values; `undefined` inherits, and zero remains active.

Execution approves the validated contract the quote sends to. For a JIT-targeted quote, it first checks for an `estimateGas`-capable account provider. It skips sufficient allowance, otherwise approves the exact input, resetting nonzero insufficient Ethereum USDT allowance first. It confirms approvals before requoting. In JIT mode, if that requote switches to the other router and needs allowance, the module approves it and requotes once more. Any further allowance shortage, or insufficient allowance for the router just approved, stops with `ALLOWANCE_INSUFFICIENT`. **A later quote, cap, minimum or slippage failure can leave approvals active and gas spent.** Confirmed approval fees are added to the result's network fee.

Persist returned transaction hashes. `FyndExecutionError` exposes `stage`, `transactions`, `submissionUnknown` and `cause`. If submission is unknown, reconcile wallet history before resubmitting.

Run one execution per account at a time. WDK takes each nonce from the pending transaction count, so the module refuses a second `swidge` from the same chain and address until the first returns. Other code sending from that account meanwhile can still reuse a nonce.

| WDK receipt | Swidge status |
| --- | --- |
| Pending or dropped | `pending` |
| Confirmed or final, succeeded | `completed` |
| Confirmed or final, reverted (including after the deadline) | `failed` |
| Not found | throws `NoSuchElementError` |

Replacement tracking belongs to the wallet. A supplied hash is not checked to be a Fynd swap, and `completed` does not mean irreversible finality.

### Errors

| Error | When |
| --- | --- |
| `ValueError` | Invalid configuration or options, missing `minAmountOut` for execution, delegated account. |
| `InvalidTokenError` | A token is not an EVM address or the native address. |
| `AccountRequiredError`, `ReadOnlyAccountRequiredError` | The call needs a writable or read-only account. |
| `MaximumFeeExceededError` | A quoted fee exceeds its cap. |
| `ProviderError` | Fynd HTTP, timeout, response-format or unexpected chain/router metadata failures. |
| `SwidgeError` | `reason` is `INVALID_TRANSACTION`, `UNSUPPORTED_ROUTER`, `SLIPPAGE_TOO_HIGH`, `COULD_NOT_MET_THRESHOLD`, `FEE_ESTIMATE_UNAVAILABLE`, `APPROVAL_FAILED`, `ALLOWANCE_INSUFFICIENT`, `EXECUTION_IN_PROGRESS` or `FYND_<STATUS>` for a failed Fynd quote. |
| `FyndExecutionError` | Execution stopped after it started; see above. |

Wallet and RPC failures can propagate their own errors. Messages and causes are not stable contracts. See [compatibility](docs/compatibility.md) for WDK and router details.

## Known limitations

- The live-fork tests have not yet been run against the updated Tycho deployments or FyndJITRouter. Local fixtures cover approvals, signing and the gas-limit override, not live routes or builder replacements.
- Hosted InBlock requires API-key enrollment by the Fynd team. The gateway selects JIT per key, with no per-request switch; `jitRouter: true` only permits those quotes locally.
- JIT gas estimation reads WDK's protected `_provider` because WDK has no public gas estimate. JIT execution requires an ordinary, non-delegated EOA account that honors `sendTransaction`'s `gasLimit`. ERC-4337 accounts are unsupported: their bundler estimates user-operation gas, so the transaction's 41,000-gas headroom would not apply. They lack `getDelegation`, so `swidge` rejects them before any request.

## Development

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

Tests need Anvil 1.7.1 on `PATH` (or `ANVIL_BIN`) and loopback ports. They run fixture contracts, Node and Bare locally. `tests/live-fork.test.js` also runs against Fynd and Ethereum's deployed routers on a mainnet fork when `ETHEREUM_RPC_URL` and either `FYND_API_KEY` or `FYND_SELF_HOSTED_URL` are set. Set `FYND_JIT_ROUTER=true` to opt into JIT for that test; the API still decides which router a quote targets. Local fixture tests verify the gas-limit override, not builder re-solving.

[Source](https://github.com/propeller-heads/fynd-tether-wdk) · [Fynd support](https://t.me/+B4CNQwv7dgIyYTJl) · [Security reports](SECURITY.md)

Copyright 2026 PropellerHeads AG. Licensed under [Apache 2.0](LICENSE).
