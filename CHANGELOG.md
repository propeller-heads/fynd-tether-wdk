# Changelog

## 0.1.0-alpha.0 (unreleased)

- Add quotes, exact-input execution, status and token discovery for all seven hosted Fynd chains.
- Support a self-hosted Fynd server through `selfHostedUrl`.
- Sign zero-fee client parameters on every executed swap so the router enforces `deadlineSeconds` (default 120).
- Require `minAmountOut` for execution.
- Apply network fee caps on Ethereum, BNB Smart Chain and Polygon.
- On Ethereum, send swaps through Fynd InBlock's `FyndJITRouter` when Fynd's quote targets it, and approve that contract; other chains keep the Tycho router.
- Pin the redeployed Ethereum Tycho router `0xe41c726421007e133a59365432fE886a73B45126`.
- Validate router calls and caller limits; preserve transaction progress after failures.
- Add Node and Bare support, declarations, tests and usage docs.
