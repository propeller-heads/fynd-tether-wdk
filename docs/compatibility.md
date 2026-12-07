# Compatibility

`0.1.0-alpha.0` is private and unpublished. Usage and configuration: [README](../README.md).

## Dependencies and runtime

| Dependency | Version |
| --- | --- |
| `@tetherto/wdk` | `1.0.0-beta.19` |
| `@tetherto/wdk-wallet` | `^1.0.0-beta.23` |
| `@tetherto/wdk-wallet-evm` | `1.0.0-beta.21` |
| `ethers` | `6.17.0` |
| `bare-node-runtime` | `1.5.1` |

ESM JavaScript, JSDoc-generated declarations, Node.js 22+, and a conditional Bare entrypoint.

`@tetherto/wdk-wallet` is a caret range on purpose. `WDK.registerProtocol` checks `instanceof SwidgeProtocol` against core's copy of `@tetherto/wdk-wallet`, and core declares a caret range, so the module must resolve the same copy. EVM beta.21 pins its own wallet beta.21, so account errors can come from a second copy and cross-package `instanceof` checks on them are unreliable.

Strict TypeScript `WDK.registerWallet(..., WalletManagerEvm, ...)` still fails on conflicting private `_seed` declarations, even without Fynd. JavaScript registration works. The type fixtures record this upstream error and check Fynd's constructor, `registerProtocol` and public interfaces.

From an RPC URL string, WDK beta.21 builds `new JsonRpcProvider(url, network, { staticNetwork: true })`, which keeps ethers' 250 ms response cache. Two transactions sent from one account within that window read the same pending nonce, and the second fails or replaces the first. Integrators should pass a provider with `cacheTimeout: -1`. This is a WDK issue, not specific to this module.

WDK has no public `quoteApprove`. Approval estimates use `quoteSendTransaction` with ERC-20 approval calldata. Tycho swaps keep WDK's gas limit. Only Ethereum swaps sent to FyndJITRouter override `gasLimit`: a fresh RPC estimate of the signed calldata plus 41,000 gas, as recommended by Fynd for re-solving. Expected network fees are estimated without that padding; unused gas is not charged, but a replacement can cost more than the estimate. JIT-targeted estimates are therefore reported as incomplete, and execution refuses `maxNetworkFeeBps` for them with `FEE_ESTIMATE_UNAVAILABLE`. WDK's `transactionMaxFee` still checks the padded transaction's maximum cost.

**WDK integration dependency:** EVM beta.21 exposes `gasLimit` on transactions, but its public `quoteSendTransaction` returns only a fee, not gas units. To avoid adding another provider configuration, JIT execution reads the account's protected `_provider` and calls `estimateGas` with the sender and signed transaction. When a validated quote targets FyndJITRouter, execution checks for an `estimateGas`-capable provider before any approval and otherwise stops with `FEE_ESTIMATE_UNAVAILABLE`. If a requote after a Tycho approval switches to FyndJITRouter, the same check stops execution at the requote, before a second approval. This is not a stable public WDK interface; Tether accepts it until WDK has a public gas estimate. The real-WDK fixture test checks that the override reaches the signed transaction.

JIT execution needs an EOA that honors `sendTransaction`'s `gasLimit`. ERC-4337 accounts do not: their bundler estimates user-operation gas. Execution already requires `getDelegation`, which `@tetherto/wdk-wallet-evm-erc-4337` accounts lack, so `swidge` rejects them before any request.

The account's provider sets the transaction chain ID. Configure WDK and Fynd for the same chain; module configuration does not verify the provider's network.

## Errors and legacy helpers

The module throws WDK's `ValueError`, `InvalidTokenError`, `AccountRequiredError`, `ReadOnlyAccountRequiredError`, `MaximumFeeExceededError`, `ProviderError` and `SwidgeError`. `FyndExecutionError` adds transaction progress; inherited legacy wrappers expose it through `cause`.

`getSupportedTokens` throws only `ProviderError`, as `ISwidgeProtocol` declares. A chain hint naming another chain returns `[]`. A `fromToken` hint returns the full list, since Fynd routes between any listed tokens.

WDK's legacy scalar fee adds unlike token denominations. Use Swidge's itemized fees. See [fees and failures](../README.md#fees-and-failures).

## Router contract

Addresses and ABI follow `tycho-execution 0.540.1`: [deployments](https://github.com/propeller-heads/tycho/blob/9accd1b26a9e40b86fe079ed97be870612ac9328/crates/tycho-execution/config/router_addresses.json), [TychoRouterV3](https://github.com/propeller-heads/tycho/blob/9accd1b26a9e40b86fe079ed97be870612ac9328/crates/tycho-execution/contracts/src/TychoRouterV3.sol). The seven addresses match the [router registry](https://raw.githubusercontent.com/propeller-heads/tycho/main/crates/tycho-execution/config/deployment_registry.json) of November 23, 2026, which records an emergency redeployment on every chain on November 16, 2026 to fix a vulnerability in the router's vault accounting. The redeployed router keeps the `singleSwap`, `sequentialSwap` and `splitSwap` signatures, the `ClientFee` type and the EIP-712 domain of `tycho-execution 0.423.0`, which the module pinned before. On December 2, 2026, each pinned router's `eip712Domain()` and `CLIENT_FEE_TYPEHASH()` matched what the module signs.

On Ethereum, `jitRouter: true` also permits quotes targeting [FyndJITRouter](https://github.com/propeller-heads/fynd/blob/main/docs/get-started/fynd-in-block-solver.md#contract-addresses) (`0x7e67f82476bb4bd4c5078F63e5a588dFD9CDD91E`, an ERC-1967 proxy). Vanilla mode is the default and accepts only Tycho. The option is ignored on other chains. FyndJITRouter has TychoRouterV3's `singleSwap`, `sequentialSwap` and `splitSwap` signatures, takes the same calldata and settles through the router. It checks client-fee signatures under the router's EIP-712 domain (`ROUTER_DOMAIN_SEPARATOR`) and rejects expired deadlines like the router; see the [contract implementation](https://github.com/propeller-heads/fynd-inblock-contracts/blob/b916741e009028f84f573fd2dbcfb92b6077edb6/src/FyndJITRouter.sol). On December 1, 2026 (block 26536717), its `ROUTER()` was the pinned Ethereum router and its `ROUTER_DOMAIN_SEPARATOR` equaled the domain the module signs.

Approvals target the quote's `transaction.to` after validation accepts it: the chain's router, or in Ethereum JIT mode also FyndJITRouter. The module does not read `/info`'s `to_address`. After approvals, a requote can switch to the other router; the module permits one additional approval round and requote, then stops on any further allowance shortage. Validation checks the outer call arguments and rejects unknown selectors; nested routes depend on Fynd and the router's executors.

The router enforces a deadline only when the client-fee receiver is nonzero (`_verifyClientSignature`). For execution, the module asks Fynd for zero-fee client parameters naming the sender, with a deadline `deadlineSeconds` ahead. Fynd leaves a zeroed 65-byte signature at `transaction.client_fee_signature_offset`. The module checks the decoded parameters, signs the `ClientFee` struct with the account's `signTypedData` (domain `TychoRouter`, version `1`, the chain ID and Tycho router address, also for a swap sent to FyndJITRouter), writes the signature over the placeholder and checks that the calldata decodes with it. With the sender as receiver, the router's fee rates resolve to the same client as the zero-receiver default for an EOA, and the client fee is zero.

Quotes are never signed or sent, so they request no client-fee parameters and accept any zero-fee parameters Fynd chooses.

`tests/live-fork.test.js` checked this on October 13, 2026 against the Ethereum router deployed then, with both the hosted API (Fynd 0.111.1) and a self-hosted Fynd 0.108.0: the on-chain EIP-712 domain and `CLIENT_FEE_TYPEHASH` match, a signed swap settles, and the router rejects it after the deadline or with a changed signature. It has not run against the redeployed router yet.

## Hosted and self-hosted Fynd

The hosted gateway serves each chain at `/v1/{slug}` and needs an API key. A self-hosted Fynd serves one chain at `/v1` without authentication. Both return the same request and response bodies. The module checks `/info` once per instance and rejects a chain ID or underlying Tycho `router_address` that differs from the pinned values with `ProviderError` (`INTERNAL_SERVER_ERROR`). Each validated quote's `transaction.to` decides the approval and swap destination, not the metadata.

The hosted gateway clears caller-supplied `X-Jit-Router` and [sets it from the API key's enrollment](https://github.com/propeller-heads/ph-nginx-auth/blob/7632104c3410ad6a891cf3b15b62f036ecb5c182/nginx/auth.lua). There is no hosted per-request control: the module's `jitRouter` option is a local opt-in, not an enrollment request or a way to force vanilla quotes with an enrolled key. Vanilla rejects JIT-targeted quotes before approval with an actionable `UNSUPPORTED_ROUTER` error. JIT mode accepts Tycho quotes too, including trades the hosted API keeps on Tycho when JIT overhead would outweigh the improvement.

A self-hosted Fynd [honors `x-jit-router: true`](https://github.com/propeller-heads/fynd/blob/21bb963d6015304cc70ce413172c9849a820f88d/fynd-rpc/src/api/jit_router.rs) when its operator configures `JIT_ROUTER_ADDRESS`; without that setting it returns Tycho quotes. The module sends the header only for self-hosted Ethereum JIT mode. See [Fynd InBlock on Ethereum](../README.md#fynd-inblock-on-ethereum).

## Unresolved

- Not yet published to npm.
- The live fork test has not run against the redeployed Ethereum router or FyndJITRouter.
- Hosted per-request router selection requires a Fynd API change; switching modes currently also requires the appropriate API key.
- A public WDK gas estimate to replace the protected `_provider` dependency for JIT gas estimation. Local fixtures verify gas headroom and forwarding, not a real builder replacement. An out-of-gas replacement reverts the whole swap; it does not fall back to the quoted route.
- Tether's Generic Implementation Requirements document has not been reviewed.
- Tether confirmation for exact-input scope, account binding, fee estimates and caps, legacy fees, original-hash status and token discovery semantics.

## Upgrades

- **WDK:** review published account methods, `_provider` access for JIT gas estimation, gas-limit pass-through, chain population, approvals, typed-data signing, receipts, errors and Swidge types. Check class identity, direct account construction and registration in a fresh packed consumer.
- **Fynd:** compare deployed responses with parser fixtures, including slippage, fee arithmetic, the signature offset, gas units, token discovery and timeout and error handling. Run the live fork test.
- **Router:** compare deployed code, ABI, EIP-712 domain, client-fee type and fee behavior against the pinned sources. On Ethereum, check that FyndJITRouter's `ROUTER()` is the pinned router and its `ROUTER_DOMAIN_SEPARATOR` matches the signing domain. Update constants, validator, fixture router and tests together.
- **Package:** rebuild declarations; test exports, cap boundaries, approvals, partial failures, status and discovery. Run Node and Bare checks, audit dependencies and inspect the pack for secrets. Record changed contracts in the changelog.
