# Changelog

## 0.1.0-alpha.0 (unreleased)

- Add quotes, exact-input execution, status and token discovery for all seven hosted Fynd chains.
- Support a self-hosted Fynd server through `selfHostedUrl`.
- Sign zero-fee client parameters on every executed swap so the router enforces `deadlineSeconds` (default 120).
- Require `minAmountOut` for execution.
- Apply network fee caps on Ethereum, BNB Smart Chain and Polygon.
- Pin the Tycho routers redeployed on all seven chains on November 16, 2026 (`tycho-execution 0.540.1`).
- Add opt-in `jitRouter` mode on Ethereum, keeping vanilla Tycho-only routing as the default and other chains unchanged. Hosted JIT requires an enrolled API key; self-hosted JIT requests use `x-jit-router: true`.
- Approve and send to the validated quote's `transaction.to`, with one extra approval/requote if the Ethereum router changes. Keep Tycho's calldata and client-fee signing domain for JIT swaps.
- Give JIT-targeted swaps 41,000 gas of headroom over the RPC estimate without padding the reported expected network fee. Report their network estimate as incomplete, so they refuse `maxNetworkFeeBps`, and check for a gas-estimating account provider before any approval.
- Keep `getSupportedTokens` within its declared errors: return `[]` for another chain, return the full list for a `fromToken` hint and report unexpected Fynd chain or router metadata as `ProviderError`.
- Validate router calls and caller limits; preserve transaction progress after failures.
- Add Node and Bare support, declarations, tests and usage docs.
