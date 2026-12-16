# Changelog

## 0.1.0-alpha.0 (unreleased)

- Add quotes, exact-input execution, status and token discovery for all nine chains hosted Fynd serves, including Arc and Elysium.
- Support a self-hosted Fynd server through `selfHostedUrl`.
- Sign zero-fee client parameters on every executed swap so the router enforces `deadlineSeconds` (default 120).
- Require `minAmountOut` for execution.
- Pin the gas limit and maximum gas price for network-capped swaps on Ethereum, BNB Smart Chain, Polygon and Arc.
- Pin the TychoRouterV3 deployments active since November 16, 2026.
- Add opt-in `jitRouter` mode on Ethereum, keeping vanilla Tycho-only routing as the default and other chains unchanged. Hosted JIT requires an enrolled API key; self-hosted JIT requests use `x-jit-router: true`.
- Approve and send to the validated quote's `transaction.to`, with one extra approval/requote if the Ethereum router changes. Keep Tycho's calldata and client-fee signing domain for JIT swaps.
- Give JIT-targeted swaps 41,000 gas of headroom over the RPC estimate without padding the reported expected network fee. Report their network estimate as incomplete, so they refuse `maxNetworkFeeBps`, and check for a gas-estimating account provider before any approval.
- Return no tokens from `getSupportedTokens` for a chain hint naming another chain, so it throws only `ProviderError`.
- Validate router calls and caller limits; preserve transaction progress after failures.
- Report failures with WDK error classes and `ProviderErrorReason` or `SwidgeErrorReason` values, keeping the original error as `cause`; six more Swidge reasons are proposed to WDK.
- Depend only on `@tetherto/wdk-wallet`, `ethers` and `bare-wdk-runtime`; `@tetherto/wdk-wallet-evm` is an optional peer dependency.
- Add Node and Bare support, hand-maintained declarations, tests and usage docs.
