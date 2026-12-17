// Copyright 2026 PropellerHeads AG

import { afterEach, describe, expect, it, vi } from 'vitest'
import { inspect } from 'node:util'
import { Interface, JsonRpcProvider, MaxUint256, ZeroAddress, makeError } from 'ethers'
import { WalletAccountReadOnlyEvm } from '@tetherto/wdk-wallet-evm'
import { MaximumFeeExceededError, ProviderRequiredError, TimeoutError, ValueError } from '@tetherto/wdk-wallet'
import FyndSwidgeProtocol from '../src/fynd-swidge.js'
import { CHAINS } from '../src/router.js'

const WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2'
const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
const USDT = '0xdac17f958d2ee523a2206206994597c13d831ec7'
const SENDER = '0x1111111111111111111111111111111111111111'
const RECEIVER = '0x2222222222222222222222222222222222222222'
const ROUTER_NATIVE = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
const JIT_ROUTER = '0x7e67f82476bb4bd4c5078f63e5a588dfd9cdd91e'
const AMOUNT = 10000n
const options = { fromToken: WETH, toToken: USDC, fromTokenAmount: AMOUNT, minAmountOut: 1n }
const SIGNATURE = '0x' + 'ab'.repeat(65)
const PLACEHOLDER = '0x' + '00'.repeat(65)
const hash = n => `0x${n.toString(16).padStart(64, '0')}`
const SWAP_HASH = hash(100)
const emptyRevert = makeError('missing revert data', 'CALL_EXCEPTION', {
  action: 'estimateGas', data: null, info: { error: { code: -32000, message: 'execution reverted' } }
})
const HOSTED_CHAINS = [
  [1, 'ethereum', 'Ethereum', 'ETH'], [8453, 'base', 'Base', 'ETH'],
  [42161, 'arbitrum', 'Arbitrum', 'ETH'], [56, 'bsc', 'BNB Smart Chain', 'BNB'],
  [137, 'polygon', 'Polygon', 'POL'], [130, 'unichain', 'Unichain', 'ETH'],
  [4663, 'robinhood', 'Robinhood Chain', 'ETH'], [5042, 'arc', 'Arc', 'USDC'],
  [99901, 'elysium', 'Elysium', 'HYPE']
]
// Independent outer ABI fixture, matching TychoRouterV3 as deployed on November 16, 2026 (unchanged since tycho-execution 0.423.0).
const abi = new Interface([
  'function singleSwap(uint256 amountIn,address tokenIn,address tokenOut,uint256 expectedAmountOut,uint256 minAmountOut,address receiver,(uint32,address,uint256,uint256,bytes) clientFeeParams,bytes swaps)'
])

function harness ({ chainId = 1, allowance = AMOUNT, config = {}, mode = 'full' } = {}) {
  const chain = Object.values(CHAINS).find(chain => chain.id === chainId)
  const state = {
    allowance, encodedQuotes: 0, valuationQuotes: 0,
    grossOutput: 20000n, routerFee: 20n, minimum: 19881n, valuation: AMOUNT,
    quotePatch: {}, infoPatch: {}, destination: chain.router, networkFee: 100n, ignoreClientFee: false, omitOffset: false,
    tokens: [{ address: WETH, symbol: 'WETH', decimals: 18, quality: 100, tax: 0 }]
  }
  const approvals = new Map()
  const account = {
    getAddress: vi.fn(async () => SENDER),
    getDelegation: vi.fn(async () => ({ isDelegated: false })),
    getAllowance: vi.fn(async () => state.allowance),
    quoteSendTransaction: vi.fn(async () => ({ fee: state.networkFee })),
    approve: vi.fn(async ({ amount }) => {
      const id = hash(approvals.size + 1)
      approvals.set(id, amount)
      return { hash: id, fee: 10n }
    }),
    waitForTransaction: vi.fn(async id => {
      state.allowance = approvals.get(id)
      return { hash: id, finality: 'confirmed', success: true, fee: 10n }
    }),
    sendTransaction: vi.fn(async () => ({ hash: SWAP_HASH, fee: 100n })),
    getTransaction: vi.fn(async () => ({ finality: 'confirmed', success: true, fee: 100n })),
    signTypedData: vi.fn(async () => SIGNATURE),
    // WDK EVM accounts keep their ethers provider here.
    _provider: {
      estimateGas: vi.fn(async ({ to }) => to === JIT_ROUTER ? 150_000n : 25n),
      getFeeData: vi.fn(async () => ({ maxFeePerGas: 4n, maxPriorityFeePerGas: 1n, gasPrice: 3n }))
    }
  }
  const fetchMock = vi.fn(async (url, request) => {
    if (url.endsWith('/info')) return Response.json({ chain_id: chain.id, router_address: chain.router, version: '0.107.1', ...state.infoPatch })
    if (url.includes('/tokens?')) return Response.json({ tokens: state.tokens, total: state.tokens.length, block: 1 })
    if (!url.endsWith('/quote')) throw new Error('Unexpected test request')
    const { orders: [order], options: requestOptions } = JSON.parse(request.body)
    const encoded = requestOptions.encoding_options !== undefined
    if (encoded) state.encodedQuotes++
    else state.valuationQuotes++
    const quote = {
      status: 'success', amount_in: order.amount, amount_out: (encoded ? state.grossOutput : state.valuation).toString(),
      gas_estimate: '100', gas_price: '1', price_impact_bps: 5
    }
    if (encoded) {
      quote.fee_breakdown = {
        router_fee: state.routerFee.toString(), client_fee: '0', min_amount_received: state.minimum.toString(),
        max_slippage: (state.grossOutput - state.routerFee - state.minimum).toString()
      }
      // Like Fynd: requested client-fee params get a zeroed signature placeholder and its offset.
      const fee = state.ignoreClientFee ? undefined : requestOptions.encoding_options.client_fee_params
      const marker = '0x' + 'cd'.repeat(65)
      const data = abi.encodeFunctionData('singleSwap', [
        order.amount, order.token_in === ZeroAddress ? ROUTER_NATIVE : order.token_in,
        order.token_out === ZeroAddress ? ROUTER_NATIVE : order.token_out,
        state.grossOutput, state.minimum, order.receiver,
        fee ? [fee.bps, fee.receiver, BigInt(fee.max_contribution), BigInt(fee.deadline), marker] : [0n, ZeroAddress, 0n, MaxUint256, '0x'],
        '0x1234'
      ])
      quote.transaction = {
        to: state.destination, value: order.token_in === ZeroAddress ? order.amount : '0',
        data: data.replace(marker.slice(2), PLACEHOLDER.slice(2)),
        ...(fee && !state.omitOffset ? { client_fee_signature_offset: (data.indexOf(marker.slice(2)) - 2) / 2 } : {})
      }
      Object.assign(quote, state.quotePatch)
    }
    return Response.json({ orders: [quote] })
  })
  vi.stubGlobal('fetch', fetchMock)
  const connected = mode === 'none' ? undefined : mode === 'read-only'
    ? { getAddress: account.getAddress, getAllowance: account.getAllowance, quoteSendTransaction: account.quoteSendTransaction, getTransaction: account.getTransaction }
    : account
  return { api: new FyndSwidgeProtocol(connected, { chainId, ...config }), account, state, fetchMock }
}

afterEach(() => vi.unstubAllGlobals())

describe('public quote and execution modes', () => {
  it('lists every officially supported hosted chain with its native currency', async () => {
    const { api } = harness()
    expect(await api.getSupportedChains()).toEqual(HOSTED_CHAINS.map(([id, _slug, name, nativeToken]) => ({ id, name, type: 'evm', nativeToken })))
  })

  it.each(HOSTED_CHAINS)('routes quotes, approvals, status and discovery on chain %i (%s)', async (chainId, slug, _name, symbol) => {
    const { api, account, fetchMock } = harness({ chainId, allowance: 0n })
    await expect(api.quoteSwidge({ ...options, toChain: String(chainId) })).resolves.toMatchObject({ networkFeeComplete: false })
    const result = await api.swidge({ ...options, toChain: slug })
    expect(result.transactions).toEqual([
      { hash: hash(1), chain: chainId, type: 'approval' }, { hash: SWAP_HASH, chain: chainId, type: 'source' }
    ])
    expect(result.fees).toEqual([
      {
        type: 'network', token: ZeroAddress, amount: 110n, chain: chainId, included: false,
        description: [1, 56, 137, 5042].includes(chainId)
          ? 'Estimated network cost for all transactions; not a settlement guarantee.'
          : 'Partial network estimate; may omit transaction costs and chain-specific fees.'
      },
      {
        type: 'protocol', token: USDC, amount: 20n, chain: chainId, included: true,
        description: 'Quoted Tycho router fee; positive-slippage fees can add to the settled fee.'
      }
    ])
    expect(account.approve).toHaveBeenCalledExactlyOnceWith({ token: WETH, spender: CHAINS[slug].router, amount: AMOUNT })
    await expect(api.getSwidgeStatus(SWAP_HASH, { fromChain: chainId, toChain: slug })).resolves.toMatchObject({ status: 'completed', transactions: [{ chain: chainId }] })
    const tokens = await api.getSupportedTokens({ fromChain: String(chainId), toChain: slug })
    expect(tokens[0]).toMatchObject({ token: ZeroAddress, symbol, chain: chainId, decimals: 18 })
    expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(
      ['info', 'quote', 'quote', 'quote', 'tokens'].map(endpoint => `/v1/${slug}/${endpoint}`))
  })

  it.each([
    [{ chainId: 2 }, 'chainId must be a supported Fynd chain ID.'],
    [{ maxProtocolFeeBps: -1 }, 'maxProtocolFeeBps is outside the supported range.'],
    [{ maxNetworkFeeBps: 1.5 }, 'maxNetworkFeeBps must be a bigint or safe integer.'],
    [{ quoteSender: 'invalid' }, 'quoteSender must be an EVM address.'],
    [{ approvalTimeoutMs: 0 }, 'approvalTimeoutMs must be a positive safe integer.'],
    [{ deadlineSeconds: 0 }, 'deadlineSeconds must be a positive safe integer.'],
    [{ deadlineSeconds: 1.5 }, 'deadlineSeconds must be a positive safe integer.'],
    [{ selfHostedUrl: 'http://localhost:3000', apiKey: 'key' }, 'selfHostedUrl cannot be combined with baseUrl or apiKey.']
  ])('rejects invalid public configuration %o', (config, message) => {
    expect(() => new FyndSwidgeProtocol(undefined, { chainId: 1, ...config })).toThrow(expect.objectContaining({ name: 'ValueError', message }))
  })

  it('keeps the API key out of inspectable protocol fields', () => {
    const secret = 'private-fynd-test-key'
    const { api } = harness({ mode: 'none', config: { apiKey: secret, quoteSender: SENDER, maxProtocolFeeBps: 10 } })
    expect(api._config).toEqual({ maxNetworkFeeBps: undefined, maxProtocolFeeBps: 10 })
    expect(api).not.toHaveProperty('settings')
    expect(api).not.toHaveProperty('api')
    expect(inspect(api, { showHidden: true, depth: null })).not.toContain(secret)
    expect(JSON.stringify(api)).not.toContain(secret)
  })

  it('copies constructor caps and quote sender before the caller mutates its configuration', async () => {
    const { account, fetchMock } = harness()
    const config = { chainId: 1, quoteSender: SENDER, maxProtocolFeeBps: 0 }
    const api = new FyndSwidgeProtocol(undefined, config)
    const executable = new FyndSwidgeProtocol(account, config)
    config.quoteSender = RECEIVER
    config.maxProtocolFeeBps = 10000
    await expect(api.quoteSwidge(options)).resolves.toMatchObject({ toTokenAmount: 19980n })
    const request = JSON.parse(fetchMock.mock.calls.find(([url]) => url.endsWith('/quote'))[1].body)
    expect(request.orders[0]).toMatchObject({ sender: SENDER, receiver: SENDER })
    await expect(executable.swidge(options)).rejects.toMatchObject({ name: 'MaximumFeeExceededError', message: 'The quoted protocol fee exceeds its cap.' })
    expect(account.approve).not.toHaveBeenCalled()
    expect(account.sendTransaction).not.toHaveBeenCalled()
  })

  it('exposes only the five adapter methods, keeping helpers outside the WDK policy surface', () => {
    const { api } = harness()
    expect(Object.getOwnPropertyNames(Object.getPrototypeOf(api)).sort()).toEqual([
      'constructor', 'getSupportedChains', 'getSupportedTokens', 'getSwidgeStatus', 'quoteSwidge', 'swidge'
    ])
    for (const helper of ['checkChain', 'request', 'prepare', 'approvalAmounts', 'networkEstimate', 'resultQuote', 'enforceLimits']) {
      expect(helper in api).toBe(false)
    }
  })

  it.each(['none', 'read-only', 'full'])('keeps %s quotes available when configured execution caps are exceeded', async mode => {
    const { api, account, state } = harness({ mode, config: { quoteSender: SENDER, maxNetworkFeeBps: 0, maxProtocolFeeBps: 0 } })
    await expect(api.quoteSwidge(options)).resolves.toMatchObject({ toTokenAmount: 19980n, networkFeeComplete: mode !== 'none' })
    if (mode !== 'full') await expect(api.swidge(options)).rejects.toMatchObject({ name: 'AccountRequiredError', message: 'A writable ordinary WDK EVM account is required.' })
    expect(state.valuationQuotes).toBe(0)
    expect(account.approve).not.toHaveBeenCalled()
    expect(account.sendTransaction).not.toHaveBeenCalled()
  })

  it('maps net receipt, minimum, itemized fees and decimal price impact through the real API parser', async () => {
    const { api, account, state } = harness()
    const result = await api.quoteSwidge(options)
    expect(result).toMatchObject({
      fromTokenAmount: AMOUNT, toTokenAmount: 19980n, toTokenAmountMin: 19881n,
      priceImpact: 0.0005, networkFeeComplete: true
    })
    expect(result.fees).toMatchObject([
      { type: 'network', amount: 100n, token: ZeroAddress, included: false },
      { type: 'protocol', amount: 20n, token: USDC, included: true }
    ])
    expect(account.approve).not.toHaveBeenCalled()
    expect(account.sendTransaction).not.toHaveBeenCalled()
    expect(state.valuationQuotes).toBe(0)
  })

  it('requires an explicit quote sender when no account is available', async () => {
    const { api, fetchMock } = harness({ mode: 'none' })
    const missing = { name: 'ReadOnlyAccountRequiredError', message: 'Connect an EVM account or configure quoteSender to quote a swap.' }
    await expect(api.quoteSwidge(options)).rejects.toMatchObject(missing)
    await expect(api.quoteSwap({ tokenIn: WETH, tokenOut: USDC, tokenInAmount: AMOUNT })).rejects.toMatchObject(missing)
    await expect(api.quoteBridge({ token: WETH, amount: AMOUNT, targetChain: 8453, recipient: RECEIVER })).rejects.toMatchObject(missing)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    [{ toTokenAmount: 1n }, 'ValueError', 'Fynd supports exact-input swaps only.'], [{ toChain: 8453 }, 'ValueError', 'Only swaps and discovery on the configured chain are supported.'],
    [{ fromTokenAmount: 0n }, 'ValueError', 'fromTokenAmount is outside the supported range.'],
    [{ fromTokenAmount: 9007199254740992 }, 'ValueError', 'fromTokenAmount must be a bigint or safe integer.'],
    [{ fromTokenAmount: 1n << 256n }, 'ValueError', 'fromTokenAmount is outside the supported range.'],
    [{ fromToken: 'ETH' }, 'InvalidTokenError', 'Use an EVM token address or the native zero address.'], [{ toToken: WETH }, 'ValueError', 'The input and output tokens must differ.'],
    [{ recipient: ZeroAddress }, 'ValueError', 'Sender and recipient must be nonzero addresses.'],
    [{ slippage: 1 }, 'ValueError', 'slippage must be a decimal from 0 (inclusive) to 1 (exclusive).'], [{ slippage: -0.1 }, 'ValueError', 'slippage must be a decimal from 0 (inclusive) to 1 (exclusive).'],
    [{ slippage: NaN }, 'ValueError', 'slippage must be a decimal from 0 (inclusive) to 1 (exclusive).'], [{ slippage: Infinity }, 'ValueError', 'slippage must be a decimal from 0 (inclusive) to 1 (exclusive).'],
    [{ refundAddress: SENDER }, 'ValueError', 'refundAddress is not supported for atomic same-chain swaps.']
  ])('rejects unsupported or invalid request %o with %s before any network request or write', async (patch, name, message) => {
    const { api, account, fetchMock } = harness()
    await expect(api.swidge({ ...options, ...patch })).rejects.toMatchObject({ name, message })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(account.approve).not.toHaveBeenCalled()
    expect(account.sendTransaction).not.toHaveBeenCalled()
  })

  it.each([
    ['delegated accounts', account => account.getDelegation.mockResolvedValue({ isDelegated: true })],
    // ERC-4337 accounts ignore gasLimit, which JIT swaps need, and have no getDelegation.
    ['accounts without getDelegation, such as ERC-4337 accounts', account => { delete account.getDelegation }]
  ])('refuses %s before requesting executable quotes', async (_name, setup) => {
    const { api, account, fetchMock } = harness({ config: { jitRouter: true } })
    setup(account)
    await expect(api.swidge(options)).rejects.toMatchObject({ name: 'ValueError', message: 'Execution requires an ordinary, non-delegated WDK EVM account.' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('checks the caller minimum before allowances can be changed', async () => {
    const { api, account } = harness({ allowance: 0n })
    await expect(api.swidge({ ...options, minAmountOut: 19882n })).rejects.toMatchObject({
      name: 'SwidgeError', reason: 'COULD_NOT_MET_THRESHOLD'
    })
    await expect(api.quoteSwidge({ ...options, minAmountOut: 19882n })).rejects.toMatchObject({
      name: 'SwidgeError', reason: 'COULD_NOT_MET_THRESHOLD'
    })
    expect(account.approve).not.toHaveBeenCalled()
    expect(account.sendTransaction).not.toHaveBeenCalled()
    await expect(api.quoteSwidge({ ...options, minAmountOut: 19881n })).resolves.toMatchObject({ toTokenAmountMin: 19881n })
  })

  it('preserves the standard minimum reason through both inherited swap delegates', async () => {
    const { api, account } = harness({ allowance: 0n })
    const legacy = { tokenIn: WETH, tokenOut: USDC, tokenInAmount: AMOUNT, minAmountOut: 19882n }
    await expect(api.quoteSwap(legacy)).rejects.toMatchObject({ name: 'SwapError', reason: 'COULD_NOT_MET_THRESHOLD' })
    await expect(api.swap(legacy)).rejects.toMatchObject({ name: 'SwapError', reason: 'COULD_NOT_MET_THRESHOLD' })
    expect(account.approve).not.toHaveBeenCalled()
    expect(account.sendTransaction).not.toHaveBeenCalled()
  })

  it('rejects a self-consistent quote and calldata that weaken the caller slippage before approving', async () => {
    const { api, account, state } = harness({ allowance: 0n })
    state.minimum = 1n
    await expect(api.swidge(options)).rejects.toMatchObject({ name: 'SwidgeError', reason: 'SLIPPAGE_TOO_HIGH' })
    expect(account.approve).not.toHaveBeenCalled()
    expect(account.sendTransaction).not.toHaveBeenCalled()
  })

  it('preserves tiny slippage text and enforces the encoder rounding to zero permitted loss', async () => {
    const { api, fetchMock, state } = harness()
    state.minimum = 19980n
    await expect(api.quoteSwidge({ ...options, slippage: 1e-7 })).resolves.toMatchObject({ toTokenAmountMin: 19980n })
    const request = JSON.parse(fetchMock.mock.calls.find(([url]) => url.endsWith('/quote'))[1].body)
    expect(request.options.encoding_options.slippage).toBe('1e-7')
  })

  it('rejects Fynd metadata for a different chain or router', async () => {
    const { api, account, state } = harness({ allowance: 0n })
    const mismatch = { name: 'ProviderError', reason: 'INTERNAL_SERVER_ERROR', message: /metadata does not match/ }
    state.infoPatch = { chain_id: 8453 }
    await expect(api.swidge(options)).rejects.toMatchObject(mismatch)
    state.infoPatch = { router_address: SENDER }
    await expect(api.swidge(options)).rejects.toMatchObject(mismatch)
    expect(account.approve).not.toHaveBeenCalled()
  })
})

describe('allowances, fresh execution and partial progress', () => {
  it('waits for exact approval, requests a fresh checked quote and includes the spent approval fee', async () => {
    const { api, account, state } = harness({ allowance: 0n })
    const result = await api.swidge(options)
    expect(account.approve).toHaveBeenCalledExactlyOnceWith({ token: WETH, spender: CHAINS.ethereum.router, amount: AMOUNT })
    expect(account.waitForTransaction).toHaveBeenCalledExactlyOnceWith(hash(1), { target: 'confirmed', timeout: 180000 })
    expect(state.encodedQuotes).toBe(2)
    expect(account.getAllowance).toHaveBeenCalledTimes(2)
    expect(result.transactions).toEqual([
      { hash: hash(1), chain: 1, type: 'approval' }, { hash: SWAP_HASH, chain: 1, type: 'source' }
    ])
    expect(result.fees[0].amount).toBe(110n)
    expect(Object.keys(account.sendTransaction.mock.calls[0][0])).toEqual(['to', 'value', 'data'])
  })

  it('in JIT router mode, approves and sends to FyndJITRouter with 41k gas headroom, signing for the Tycho router', async () => {
    const { api, account, state } = harness({ allowance: 0n, config: { jitRouter: true } })
    state.destination = JIT_ROUTER
    // This metadata is neither required nor a source of the spender/destination.
    state.infoPatch = { to_address: SENDER }
    await expect(api.quoteSwidge(options)).resolves.toMatchObject({ toTokenAmountMin: 19881n })
    const estimate = account.quoteSendTransaction.mock.calls[0][0]
    expect(new Interface(['function approve(address,uint256)']).decodeFunctionData('approve', estimate.data)[0].toLowerCase()).toBe(JIT_ROUTER)
    const result = await api.swidge(options)
    expect(account.approve).toHaveBeenCalledExactlyOnceWith({ token: WETH, spender: JIT_ROUTER, amount: AMOUNT })
    const sent = account.sendTransaction.mock.calls[0][0]
    expect(sent).toMatchObject({ to: JIT_ROUTER, gasLimit: 191_000n })
    expect(account._provider.estimateGas).toHaveBeenCalledExactlyOnceWith({ from: SENDER, to: JIT_ROUTER, value: 0n, data: sent.data })
    // The reported fee is the estimate without headroom: 100 for the swap plus the 10 approval.
    expect(account.quoteSendTransaction).toHaveBeenLastCalledWith({ to: JIT_ROUTER, value: 0n, data: sent.data })
    expect(result.fees[0]).toMatchObject({ type: 'network', amount: 110n })
    expect(account.signTypedData.mock.calls[0][0].domain.verifyingContract).toBe(CHAINS.ethereum.router)
  })

  it.each([undefined, { estimateGas: 0 }])('rejects a JIT execution with an unusable provider (%j) before approvals', async provider => {
    const { api, account, state } = harness({ allowance: 0n, config: { jitRouter: true } })
    state.destination = JIT_ROUTER
    account._provider = provider
    await expect(api.quoteSwidge(options)).resolves.toMatchObject({ toTokenAmountMin: 19881n })
    await expect(api.swidge(options)).rejects.toMatchObject({ name: 'SwidgeError', reason: 'FEE_ESTIMATE_UNAVAILABLE' })
    expect(account.approve).not.toHaveBeenCalled()
    expect(account.waitForTransaction).not.toHaveBeenCalled()
    expect(account.sendTransaction).not.toHaveBeenCalled()
  })

  it('in vanilla mode, rejects a FyndJITRouter quote from an enrolled API key before any approval', async () => {
    const { api, account, state } = harness({ allowance: 0n })
    state.destination = JIT_ROUTER
    await expect(api.quoteSwidge(options)).rejects.toMatchObject({ name: 'SwidgeError', reason: 'UNSUPPORTED_ROUTER' })
    await expect(api.swidge(options)).rejects.toMatchObject({ name: 'SwidgeError', reason: 'UNSUPPORTED_ROUTER' })
    expect(account.approve).not.toHaveBeenCalled()
    expect(account.sendTransaction).not.toHaveBeenCalled()
  })

  // Fynd's nth quote names routers[n], or the last one. Each quote reads the allowance once, after
  // Fynd answers, so the read sets the router of the next quote.
  function switchingRouters (routers, { approvedTycho = true } = {}) {
    const { api, account, state } = harness({ allowance: 0n, config: { jitRouter: true } })
    const allowances = new Map()
    let quotes = 0
    state.destination = routers[0]
    account.getAllowance.mockImplementation(async (_token, spender) => {
      state.destination = routers[Math.min(++quotes, routers.length - 1)]
      return spender === CHAINS.ethereum.router && !approvedTycho ? 0n : allowances.get(spender) ?? 0n
    })
    account.approve.mockImplementation(async ({ spender, amount }) => {
      allowances.set(spender, amount)
      return { hash: hash(allowances.size), fee: 10n }
    })
    return { api, account }
  }

  it.each([
    [CHAINS.ethereum.router, JIT_ROUTER, 191_000n],
    [JIT_ROUTER, CHAINS.ethereum.router, undefined]
  ])('in JIT router mode, approves once when the requote switches from %s to %s', async (first, second, gasLimit) => {
    const { api, account } = switchingRouters([first, second])
    const result = await api.swidge(options)
    expect(account.approve.mock.calls.map(([request]) => request.spender)).toEqual([first, second])
    expect(result.transactions.map(tx => tx.type)).toEqual(['approval', 'approval', 'source'])
    expect(result.fees[0]).toMatchObject({ type: 'network', amount: 120n })
    const sent = account.sendTransaction.mock.calls[0][0]
    expect(sent.to).toBe(second)
    expect(sent.gasLimit).toBe(gasLimit)
  })

  it('stops when the requote switches routers a second time and still lacks allowance', async () => {
    const { api, account } = switchingRouters([CHAINS.ethereum.router, JIT_ROUTER, CHAINS.ethereum.router], { approvedTycho: false })
    await expect(api.swidge(options)).rejects.toMatchObject({
      name: 'FyndExecutionError', reason: 'APPROVAL_FAILED',
      stage: 'quote refresh', transactions: [{ type: 'approval' }, { type: 'approval' }],
      cause: { reason: 'APPROVAL_FAILED' }
    })
    expect(account.sendTransaction).not.toHaveBeenCalled()
  })

  it('stops when the requote names the router it just approved and its allowance is still short', async () => {
    const { api, account } = switchingRouters([CHAINS.ethereum.router], { approvedTycho: false })
    await expect(api.swidge(options)).rejects.toMatchObject({
      name: 'FyndExecutionError', reason: 'APPROVAL_FAILED',
      stage: 'quote refresh', transactions: [{ type: 'approval' }], cause: { reason: 'APPROVAL_FAILED' }
    })
    expect(account.sendTransaction).not.toHaveBeenCalled()
  })

  it('checks JIT provider support again if the requote changes from Tycho to JIT', async () => {
    const { api, account } = switchingRouters([CHAINS.ethereum.router, JIT_ROUTER])
    account._provider = undefined
    await expect(api.swidge(options)).rejects.toMatchObject({
      name: 'FyndExecutionError', reason: 'FEE_ESTIMATE_UNAVAILABLE',
      stage: 'quote refresh', transactions: [{ hash: hash(1), type: 'approval' }], submissionUnknown: false,
      cause: { reason: 'FEE_ESTIMATE_UNAVAILABLE' }
    })
    expect(account.approve).toHaveBeenCalledExactlyOnceWith({ token: WETH, spender: CHAINS.ethereum.router, amount: AMOUNT })
    expect(account.sendTransaction).not.toHaveBeenCalled()
  })

  it.each([
    ['a self-hosted Ethereum Fynd in JIT router mode', 1, { jitRouter: true, selfHostedUrl: 'http://localhost:3000' }, 'true'],
    ['a self-hosted Ethereum Fynd in vanilla mode', 1, { selfHostedUrl: 'http://localhost:3000' }, undefined],
    ['a self-hosted Base Fynd, which has no FyndJITRouter', 8453, { jitRouter: true, selfHostedUrl: 'http://localhost:3000' }, undefined],
    ['the hosted API, whose gateway sets it per API key', 1, { jitRouter: true }, undefined]
  ])('sends x-jit-router %s', async (_name, chainId, config, header) => {
    const { api, account, fetchMock } = harness({ chainId, config })
    await api.swidge(options)
    expect(fetchMock.mock.calls.map(([, request]) => request.headers['x-jit-router'])).toEqual(fetchMock.mock.calls.map(() => header))
    // Tycho router swaps keep WDK's own gas limit, in either mode and on every chain.
    expect(Object.keys(account.sendTransaction.mock.calls[0][0])).toEqual(['to', 'value', 'data'])
  })

  it('resets nonzero insufficient Ethereum USDT allowance before exact approval', async () => {
    const { api, account } = harness({ allowance: 1n })
    await api.swidge({ ...options, fromToken: USDT })
    expect(account.approve.mock.calls.map(([request]) => request.amount)).toEqual([0n, AMOUNT])
    expect(account.waitForTransaction.mock.calls.map(([id]) => id)).toEqual([hash(1), hash(2)])
    expect(account.waitForTransaction.mock.invocationCallOrder[0]).toBeLessThan(account.approve.mock.invocationCallOrder[1])
  })

  it('does not reset an ordinary token with insufficient nonzero allowance', async () => {
    const { api, account } = harness({ allowance: 1n })
    await api.swidge(options)
    expect(account.approve.mock.calls.map(([request]) => request.amount)).toEqual([AMOUNT])
  })

  it('stops when allowance cannot be read instead of trying an approval', async () => {
    const { api, account } = harness()
    const failure = new Error('allowance RPC unavailable')
    account.getAllowance.mockRejectedValue(failure)
    await expect(api.swidge(options)).rejects.toBe(failure)
    expect(account.approve).not.toHaveBeenCalled()
    expect(account.sendTransaction).not.toHaveBeenCalled()
  })

  it.each([
    ['NETWORK_ERROR', 'ProviderError', { reason: 'NETWORK_ERROR' }], ['SERVER_ERROR', 'ProviderError', { reason: 'INTERNAL_SERVER_ERROR' }],
    ['TIMEOUT', 'ProviderError', { reason: 'REQUEST_TIMEOUT' }],
    ['ECONNREFUSED', 'ProviderError', { reason: 'NETWORK_ERROR' }],
    ['CALL_EXCEPTION', 'InvalidTokenError', { message: 'fromToken is not an ERC-20 token on this chain.' }],
    ['BAD_DATA', 'InvalidTokenError', { message: 'fromToken is not an ERC-20 token on this chain.' }]
  ])('maps an ethers %s from the allowance read to %s with its cause', async (code, name, extra) => {
    const { api, account } = harness()
    const failure = code === 'ECONNREFUSED'
      ? Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8545'), { code })
      : makeError('allowance read failed', code)
    account.getAllowance.mockRejectedValue(failure)
    await expect(api.quoteSwidge(options)).rejects.toMatchObject({ name, ...extra, cause: failure })
    await expect(api.swidge(options)).rejects.toMatchObject({ name, ...extra, cause: failure })
    expect(account.approve).not.toHaveBeenCalled()
  })

  it.each([
    // A revert, as ethers reports it from a node: revert data, or a revert message without data.
    ['a revert with data', makeError('execution reverted', 'CALL_EXCEPTION', { data: '0x', info: { error: { code: 3, message: 'execution reverted' } } }), 'InvalidTokenError'],
    ['a revert message', makeError('missing revert data', 'CALL_EXCEPTION', { data: null, info: { error: { code: -32000, message: 'execution reverted' } } }), 'InvalidTokenError'],
    // ethers files every eth_call JSON-RPC error as CALL_EXCEPTION, including a rate limit.
    ['a rate limit', makeError('missing revert data', 'CALL_EXCEPTION', { data: null, info: { error: { code: -32005, message: 'limit exceeded' } } }), 'ProviderError']
  ])('tells %s on the allowance read apart from other JSON-RPC errors', async (_name, failure, name) => {
    const { api, account } = harness()
    account.getAllowance.mockRejectedValue(failure)
    const expected = name === 'ProviderError' ? { reason: 'INTERNAL_SERVER_ERROR' } : { message: 'fromToken is not an ERC-20 token on this chain.' }
    await expect(api.quoteSwidge(options)).rejects.toMatchObject({ name, ...expected, cause: failure })
  })

  it('falls back to Fynd gas when USD₮ transferFrom reverts without data before approval', async () => {
    const { api, account, state } = harness({ allowance: 0n })
    state.quotePatch = { gas_price: '3' }
    account.quoteSendTransaction.mockResolvedValueOnce({ fee: 11n }).mockRejectedValueOnce(emptyRevert)
    const quote = await api.quoteSwidge({ ...options, fromToken: USDT })
    expect(quote.networkFeeComplete).toBe(false)
    expect(quote.fees[0]).toMatchObject({ type: 'network', amount: 311n })
  })

  it.each(['approve', 'sendTransaction'])('recognizes an empty revert during the final %s estimate', async method => {
    const { api, account } = harness({ allowance: method === 'approve' ? 0n : AMOUNT })
    account[method].mockRejectedValue(emptyRevert)
    await expect(api.swidge(options)).rejects.toMatchObject({
      name: 'FyndExecutionError', reason: 'EXECUTION_REVERTED', cause: emptyRevert,
      stage: method === 'approve' ? 'approval' : 'swap submission', transactions: [], submissionUnknown: false
    })
  })

  it.each(['approve', 'sendTransaction'])('reports a rate limit during the final %s estimate as a provider failure', async method => {
    const { api, account } = harness({ allowance: method === 'approve' ? 0n : AMOUNT })
    const failure = makeError('missing revert data', 'CALL_EXCEPTION', { action: 'estimateGas', data: null })
    account[method].mockRejectedValue(failure)
    await expect(api.swidge(options)).rejects.toMatchObject({ name: 'ProviderError', reason: 'INTERNAL_SERVER_ERROR', cause: failure })
  })

  it('preserves prior approval progress when the final swap estimate fails before broadcast', async () => {
    const { api, account } = harness({ allowance: 0n })
    const failure = makeError('missing revert data', 'CALL_EXCEPTION', { action: 'estimateGas', data: null })
    account.sendTransaction.mockRejectedValue(failure)
    await expect(api.swidge(options)).rejects.toMatchObject({
      name: 'FyndExecutionError', reason: 'PROVIDER_ERROR', submissionUnknown: false,
      transactions: [{ hash: hash(1), type: 'approval' }],
      cause: { name: 'ProviderError', reason: 'INTERNAL_SERVER_ERROR', cause: failure }
    })
  })

  it.each([
    ['approve', 0n, new ValueError('USDT requires the current allowance to be reset')],
    ['approve', 0n, new ProviderRequiredError('The wallet must be connected to a provider to approve funds.')],
    ['sendTransaction', AMOUNT, new MaximumFeeExceededError('Exceeded maximum fee cost for transaction operation.')],
    ['sendTransaction', AMOUNT, makeError('execution reverted', 'CALL_EXCEPTION', { data: '0x' })]
  ])('rethrows a WDK %s error raised before anything is broadcast as is', async (method, allowance, failure) => {
    const { api, account } = harness({ allowance })
    account[method].mockRejectedValue(failure)
    const error = await api.swidge(options).catch(error => error)
    if (failure.code === 'CALL_EXCEPTION') {
      // A simulation revert is not a WDK error class; it stays wrapped but is known unsent.
      expect(error).toMatchObject({ name: 'FyndExecutionError', reason: 'EXECUTION_REVERTED', submissionUnknown: false, transactions: [], cause: failure })
    } else {
      expect(error).toBe(failure)
    }
  })

  it('keeps a pre-broadcast swap rejection after a confirmed approval as known-unsent progress', async () => {
    const { api, account } = harness({ allowance: 0n })
    const failure = new MaximumFeeExceededError('Exceeded maximum fee cost for transaction operation.')
    account.sendTransaction.mockRejectedValue(failure)
    await expect(api.swidge(options)).rejects.toMatchObject({
      name: 'FyndExecutionError', reason: 'EXECUTION_FAILED', stage: 'swap submission', submissionUnknown: false,
      transactions: [{ hash: hash(1), type: 'approval' }], cause: failure
    })
  })

  it('carries an insufficient-funds cause as the WDK reason', async () => {
    const { api, account } = harness()
    account.sendTransaction.mockRejectedValue(makeError('insufficient funds', 'INSUFFICIENT_FUNDS'))
    await expect(api.swidge(options)).rejects.toMatchObject({
      name: 'FyndExecutionError', reason: 'INSUFFICIENT_BALANCE', submissionUnknown: false
    })
  })

  it.each([
    { finality: 'confirmed', success: false, fee: 10n },
    { finality: 'dropped', success: false, fee: 10n },
    { finality: 'pending', success: true, fee: 10n }
  ])('retains a sent approval and stops on an unsuccessful receipt %o', async receipt => {
    const { api, account } = harness({ allowance: 0n })
    account.waitForTransaction.mockResolvedValue(receipt)
    await expect(api.swidge(options)).rejects.toMatchObject({
      name: 'FyndExecutionError', reason: 'APPROVAL_FAILED', submissionUnknown: false,
      transactions: [{ hash: hash(1), chain: 1, type: 'approval' }]
    })
    expect(account.sendTransaction).not.toHaveBeenCalled()
  })

  it('retains an approval hash when its receipt fee is malformed', async () => {
    const { api, account } = harness({ allowance: 0n })
    account.waitForTransaction.mockResolvedValue({ finality: 'confirmed', success: true, fee: undefined })
    await expect(api.swidge(options)).rejects.toMatchObject({
      name: 'FyndExecutionError', reason: 'EXECUTION_FAILED', transactions: [{ hash: hash(1) }], submissionUnknown: false
    })
    expect(account.sendTransaction).not.toHaveBeenCalled()
  })

  it('reports confirmation timeout separately from an unknown broadcast', async () => {
    const { api, account } = harness({ allowance: 0n })
    account.waitForTransaction.mockRejectedValue(new TimeoutError('confirmation timed out'))
    await expect(api.swidge(options)).rejects.toMatchObject({
      name: 'FyndExecutionError', reason: 'APPROVAL_TIMEOUT', submissionUnknown: false, transactions: [{ hash: hash(1) }]
    })
  })

  it('preserves approval progress if the fresh post-approval quote fails', async () => {
    const { api, account, state } = harness({ allowance: 0n })
    account.waitForTransaction.mockImplementation(async () => {
      state.allowance = AMOUNT
      state.quotePatch = { status: 'encoding_failed', transaction: null }
      return { finality: 'confirmed', success: true, fee: 10n }
    })
    await expect(api.swidge(options)).rejects.toMatchObject({
      name: 'FyndExecutionError', reason: 'PROVIDER_ERROR', stage: 'quote refresh', transactions: [{ hash: hash(1) }], submissionUnknown: false
    })
    expect(account.sendTransaction).not.toHaveBeenCalled()
  })

  it('preserves the approval hash if a refreshed quote weakens the caller slippage', async () => {
    const { api, account, state } = harness({ allowance: 0n })
    account.waitForTransaction.mockImplementation(async () => {
      state.allowance = AMOUNT
      state.minimum = 1n
      return { finality: 'confirmed', success: true, fee: 10n }
    })
    await expect(api.swidge(options)).rejects.toMatchObject({
      name: 'FyndExecutionError', stage: 'quote refresh', transactions: [{ hash: hash(1) }], submissionUnknown: false,
      reason: 'SLIPPAGE_TOO_HIGH', cause: { reason: 'SLIPPAGE_TOO_HIGH' }
    })
    expect(account.sendTransaction).not.toHaveBeenCalled()
  })

  it('preserves earlier hashes and marks an ambiguous swap submission without a retry', async () => {
    const { api, account } = harness({ allowance: 0n })
    account.sendTransaction.mockRejectedValue(new Error('RPC connection closed after submission'))
    await expect(api.swidge(options)).rejects.toMatchObject({
      name: 'FyndExecutionError', stage: 'swap submission', transactions: [{ hash: hash(1) }], submissionUnknown: true, reason: 'BROADCAST_OUTCOME_UNKNOWN'
    })
    expect(account.sendTransaction).toHaveBeenCalledTimes(1)
  })

  it('skips excess allowance and preserves the swap hash without reading optional submission fees', async () => {
    const { api, account, state } = harness({ allowance: AMOUNT + 1n })
    account.sendTransaction.mockResolvedValue({ hash: SWAP_HASH, get fee () { throw new Error('invalid optional field') } })
    const result = await api.swidge(options)
    expect(result).toMatchObject({ id: SWAP_HASH, hash: SWAP_HASH })
    expect(result.transactions).toEqual([{ hash: SWAP_HASH, chain: 1, type: 'source' }])
    expect(account.approve).not.toHaveBeenCalled()
    expect(account.sendTransaction).toHaveBeenCalledTimes(1)
    expect(state.encodedQuotes).toBe(1)
  })

  it.each(['approval', 'swap'])('treats a missing %s hash as an unknown submission', async stage => {
    const { api, account } = harness({ allowance: stage === 'approval' ? 0n : AMOUNT })
    account[stage === 'approval' ? 'approve' : 'sendTransaction'].mockResolvedValue({ fee: 1n })
    await expect(api.swidge(options)).rejects.toMatchObject({
      name: 'FyndExecutionError', reason: 'BROADCAST_OUTCOME_UNKNOWN', transactions: [], submissionUnknown: true
    })
  })
})

describe('requested fee caps', () => {
  it.each(['maxNetworkFeeBps', 'maxProtocolFeeBps'])('snapshots %s before awaiting account inspection', async field => {
    const { api, account } = harness()
    let resolveDelegation
    account.getDelegation.mockImplementation(() => new Promise(resolve => { resolveDelegation = resolve }))
    const config = { [field]: 0 }
    const pending = api.swidge(options, config)
    config[field] = 10000
    resolveDelegation({ isDelegated: false })
    const fee = field === 'maxNetworkFeeBps' ? 'network' : 'protocol'
    await expect(pending).rejects.toMatchObject({ name: 'MaximumFeeExceededError', message: `The quoted ${fee} fee exceeds its cap.` })
    expect(account.approve).not.toHaveBeenCalled()
    expect(account.sendTransaction).not.toHaveBeenCalled()
  })

  it('accepts protocol-cap equality and blocks an exceeded cap before approval', async () => {
    const { api, account } = harness({ allowance: 0n })
    await expect(api.swidge(options, { maxProtocolFeeBps: 9 })).rejects.toMatchObject({ name: 'MaximumFeeExceededError', message: 'The quoted protocol fee exceeds its cap.' })
    expect(account.approve).not.toHaveBeenCalled()
    await expect(api.swidge(options, { maxProtocolFeeBps: 10 })).resolves.toMatchObject({ id: SWAP_HASH })
  })

  it('uses native input directly for the network-cap boundary', async () => {
    const { api, account, state } = harness()
    await expect(api.swidge({ ...options, fromToken: ZeroAddress }, { maxNetworkFeeBps: 99 })).rejects.toMatchObject({ name: 'MaximumFeeExceededError', message: 'The quoted network fee exceeds its cap.' })
    expect(account.sendTransaction).not.toHaveBeenCalled()
    await expect(api.swidge({ ...options, fromToken: ZeroAddress }, { maxNetworkFeeBps: 100 })).resolves.toMatchObject({ id: SWAP_HASH })
    expect(state.valuationQuotes).toBe(0)
    expect(account.sendTransaction).toHaveBeenCalledWith(expect.objectContaining({ value: AMOUNT, gasLimit: 25n, type: 2, maxFeePerGas: 4n, maxPriorityFeePerGas: 1n }))
    expect(account.getAllowance).not.toHaveBeenCalled()
    expect(account.approve).not.toHaveBeenCalled()
  })

  it('checks a changed legacy gas price against the cap and pins it on send', async () => {
    const { api, account } = harness()
    account._provider.getFeeData.mockResolvedValue({ maxFeePerGas: null, maxPriorityFeePerGas: null, gasPrice: 5n })
    await expect(api.swidge(options, { maxNetworkFeeBps: 124 })).rejects.toMatchObject({ name: 'MaximumFeeExceededError', message: 'The quoted network fee exceeds its cap.' })
    expect(account.sendTransaction).not.toHaveBeenCalled()
    const result = await api.swidge(options, { maxNetworkFeeBps: 125 })
    expect(result.fees[0].amount).toBe(125n)
    expect(account.sendTransaction).toHaveBeenCalledWith(expect.objectContaining({ gasLimit: 25n, type: 0, gasPrice: 5n }))
  })

  it.each([
    [WETH, 0n], [USDT, 1n]
  ])('rejects network-capped %s execution requiring approvals even when mock gas estimates succeed', async (fromToken, allowance) => {
    const { api, account } = harness({ allowance })
    await expect(api.swidge({ ...options, fromToken }, { maxNetworkFeeBps: 10000 })).rejects.toMatchObject({ name: 'SwidgeError', reason: 'FEE_ESTIMATE_UNAVAILABLE' })
    expect(account.approve).not.toHaveBeenCalled()
    expect(account.waitForTransaction).not.toHaveBeenCalled()
    expect(account.sendTransaction).not.toHaveBeenCalled()
  })

  it.each([WETH, ZeroAddress])('refuses a network cap for a JIT swap of %s without padding the reported fee', async fromToken => {
    const { api, account, state } = harness({ config: { jitRouter: true } })
    state.destination = JIT_ROUTER
    await expect(api.swidge({ ...options, fromToken }, { maxNetworkFeeBps: 10000 }))
      .rejects.toMatchObject({ name: 'SwidgeError', reason: 'FEE_ESTIMATE_UNAVAILABLE' })
    const quote = await api.quoteSwidge({ ...options, fromToken })
    expect(quote.networkFeeComplete).toBe(false)
    expect(quote.fees[0]).toMatchObject({ type: 'network', amount: 100n })
    expect(account.approve).not.toHaveBeenCalled()
    expect(account.sendTransaction).not.toHaveBeenCalled()
  })

  it('still permits a network cap for a preapproved Tycho quote in JIT mode', async () => {
    const { api } = harness({ config: { jitRouter: true } })
    await expect(api.swidge(options, { maxNetworkFeeBps: 100 }))
      .resolves.toMatchObject({ id: SWAP_HASH, networkFeeComplete: true })
  })

  it('rechecks the protocol cap after a confirmed approval', async () => {
    const { api, account, state } = harness({ allowance: 0n })
    account.waitForTransaction.mockImplementation(async () => {
      state.allowance = AMOUNT
      state.routerFee = 40n
      return { finality: 'confirmed', success: true, fee: 10n }
    })
    await expect(api.swidge(options, { maxProtocolFeeBps: 10 })).rejects.toMatchObject({
      name: 'FyndExecutionError', reason: 'EXECUTION_FAILED', transactions: [{ hash: hash(1) }],
      cause: { name: 'MaximumFeeExceededError', message: 'The quoted protocol fee exceeds its cap.' }
    })
    expect(account.sendTransaction).not.toHaveBeenCalled()
  })

  it.each([
    ['an empty revert', emptyRevert, 'EXECUTION_REVERTED'],
    ['revert data', makeError('execution reverted', 'CALL_EXCEPTION', { data: '0x' }), 'EXECUTION_REVERTED'],
    ['insufficient funds', makeError('insufficient funds', 'INSUFFICIENT_FUNDS'), 'INSUFFICIENT_BALANCE']
  ])('reports %s during capped and JIT gas estimates as a known simulation failure', async (_label, failure, reason) => {
    const capped = harness()
    capped.account._provider.estimateGas.mockRejectedValue(failure)
    await expect(capped.api.swidge(options, { maxNetworkFeeBps: 100 })).rejects.toMatchObject({
      name: 'FyndExecutionError', reason, stage: 'swap submission', submissionUnknown: false, transactions: [], cause: failure
    })
    expect(capped.account.sendTransaction).not.toHaveBeenCalled()

    const jit = harness({ allowance: 0n, config: { jitRouter: true } })
    jit.state.destination = JIT_ROUTER
    jit.account._provider.estimateGas.mockRejectedValue(failure)
    await expect(jit.api.swidge(options)).rejects.toMatchObject({
      name: 'FyndExecutionError', reason, stage: 'swap submission', submissionUnknown: false,
      transactions: [{ hash: hash(1), chain: 1, type: 'approval' }], cause: failure
    })
    expect(jit.account.sendTransaction).not.toHaveBeenCalled()
  })

  it.each([false, true])('keeps a rate limit on a direct gas estimate as a provider failure (JIT: %s)', async jitRouter => {
    const { api, account, state } = harness({ config: { jitRouter } })
    if (jitRouter) state.destination = JIT_ROUTER
    const failure = makeError('missing revert data', 'CALL_EXCEPTION', { action: 'estimateGas', data: null, info: { error: { message: 'rate limited' } } })
    account._provider.estimateGas.mockRejectedValue(failure)
    await expect(api.swidge(options, jitRouter ? {} : { maxNetworkFeeBps: 100 })).rejects.toMatchObject({
      name: 'ProviderError', reason: 'INTERNAL_SERVER_ERROR', cause: failure
    })
    expect(account.sendTransaction).not.toHaveBeenCalled()
  })

  it('refuses a requested cap when a preapproved swap cannot be estimated', async () => {
    const { api, account } = harness()
    account.quoteSendTransaction.mockRejectedValueOnce(makeError('execution reverted', 'CALL_EXCEPTION', { data: '0x' }))
    await expect(api.swidge(options, { maxNetworkFeeBps: 10000 })).rejects.toMatchObject({ name: 'SwidgeError', reason: 'FEE_ESTIMATE_UNAVAILABLE' })
    expect(account.approve).not.toHaveBeenCalled()
  })

  it('does not claim a zero estimate proves a free network transaction', async () => {
    const { api, account, state } = harness()
    state.networkFee = 0n
    await expect(api.swidge(options, { maxNetworkFeeBps: 0 })).rejects.toMatchObject({ name: 'SwidgeError', reason: 'FEE_ESTIMATE_UNAVAILABLE' })
    expect(account.sendTransaction).not.toHaveBeenCalled()
  })

  it('omits an unavailable network fee rather than reporting it as zero', async () => {
    const { api, account, state } = harness()
    state.quotePatch = { gas_price: undefined }
    account.quoteSendTransaction.mockRejectedValue(makeError('execution reverted', 'CALL_EXCEPTION', { data: '0x' }))
    const result = await api.quoteSwidge(options)
    expect(result.networkFeeComplete).toBe(false)
    expect(result.fees.map(fee => fee.type)).toEqual(['protocol'])
    expect(result.fees[0]).toMatchObject({ token: USDC, amount: 20n })
  })

  it('reports estimate failures other than a simulation revert instead of falling back', async () => {
    const { api, account } = harness()
    const missing = new ProviderRequiredError('The wallet must be connected to a provider to quote send transaction operations.')
    account.quoteSendTransaction.mockRejectedValueOnce(missing)
    await expect(api.quoteSwidge(options)).rejects.toBe(missing)
    const outage = makeError('server error', 'SERVER_ERROR')
    account.quoteSendTransaction.mockRejectedValueOnce(outage)
    await expect(api.quoteSwidge(options)).rejects.toMatchObject({ name: 'ProviderError', reason: 'INTERNAL_SERVER_ERROR', cause: outage })
    const rateLimit = makeError('missing revert data', 'CALL_EXCEPTION', { data: null, info: { error: { message: 'rate limited' } } })
    account.quoteSendTransaction.mockRejectedValueOnce(rateLimit)
    await expect(api.quoteSwidge(options)).rejects.toMatchObject({ name: 'ProviderError', reason: 'INTERNAL_SERVER_ERROR', cause: rateLimit })
  })

  it.each([56, 137, 5042])('applies network caps on chain %i, which has no L1 data fee', async chainId => {
    const { api, account } = harness({ chainId })
    await expect(api.quoteSwidge(options)).resolves.toMatchObject({ networkFeeComplete: true })
    await expect(api.swidge({ ...options, fromToken: ZeroAddress }, { maxNetworkFeeBps: 99 })).rejects.toMatchObject({ name: 'MaximumFeeExceededError', message: 'The quoted network fee exceeds its cap.' })
    await expect(api.swidge({ ...options, fromToken: ZeroAddress }, { maxNetworkFeeBps: 100 })).resolves.toMatchObject({ id: SWAP_HASH })
    expect(account.sendTransaction).toHaveBeenCalledTimes(1)
  })

  it.each(HOSTED_CHAINS.filter(([id]) => ![1, 56, 137, 5042].includes(id)))('rejects unverified network caps on chain %i (%s)', async (chainId) => {
    const { api, account } = harness({ chainId })
    await expect(api.swidge(options, { maxNetworkFeeBps: 10000 })).rejects.toMatchObject({ name: 'SwidgeError', reason: 'FEE_ESTIMATE_UNAVAILABLE' })
    expect(account.sendTransaction).not.toHaveBeenCalled()
    await expect(api.quoteSwidge(options)).resolves.toMatchObject({ networkFeeComplete: false })
  })
})

describe('status, discovery and inherited WDK delegates', () => {
  it.each([
    [{ finality: 'dropped' }, 'pending'], [{ finality: 'final', success: false }, 'failed'],
    [{ finality: 'safe', success: true }, 'pending'], [{ finality: 'confirmed' }, 'pending']
  ])('maps receipt %j without guessing replacements', async (receipt, status) => {
    const { api, account } = harness()
    account.getTransaction.mockResolvedValue(receipt)
    await expect(api.getSwidgeStatus(SWAP_HASH)).resolves.toEqual({
      status, transactions: [{ hash: SWAP_HASH, chain: 1, type: 'source' }]
    })
    expect(account.getTransaction).toHaveBeenCalledExactlyOnceWith(SWAP_HASH)
  })

  it('keeps missing transactions and provider errors distinct from pending', async () => {
    const { api, account } = harness()
    account.getTransaction.mockResolvedValueOnce(null)
    await expect(api.getSwidgeStatus(SWAP_HASH)).rejects.toMatchObject({ name: 'NoSuchElementError', message: 'The transaction was not found.' })
    const failure = new Error('provider unavailable')
    account.getTransaction.mockRejectedValueOnce(failure)
    await expect(api.getSwidgeStatus(SWAP_HASH)).rejects.toBe(failure)
    const timeout = makeError('timeout', 'TIMEOUT')
    const malformed = makeError('malformed transaction', 'BAD_DATA')
    account.getTransaction.mockRejectedValueOnce(malformed)
    await expect(api.getSwidgeStatus(SWAP_HASH)).rejects.toMatchObject({ name: 'ProviderError', reason: 'INTERNAL_SERVER_ERROR', cause: malformed })
    account.getTransaction.mockRejectedValueOnce(timeout)
    await expect(api.getSwidgeStatus(SWAP_HASH)).rejects.toMatchObject({ name: 'ProviderError', reason: 'REQUEST_TIMEOUT', cause: timeout })
    const rpcError = makeError('could not coalesce error', 'UNKNOWN_ERROR', { error: { code: -32005, message: 'limit exceeded' } })
    account.getTransaction.mockRejectedValueOnce(rpcError)
    await expect(api.getSwidgeStatus(SWAP_HASH)).rejects.toMatchObject({ name: 'ProviderError', reason: 'INTERNAL_SERVER_ERROR', cause: rpcError })
    await expect(api.getSwidgeStatus('0x123')).rejects.toMatchObject({ name: 'ValueError', message: 'id must be a transaction hash.' })
  })

  it('reports an unreachable RPC through a real WDK account as a network ProviderError', async () => {
    const provider = new JsonRpcProvider('http://127.0.0.1:1', 1, { staticNetwork: true, cacheTimeout: -1 })
    try {
      const account = new WalletAccountReadOnlyEvm(SENDER, { provider })
      const api = new FyndSwidgeProtocol(account, { chainId: 1 })
      await expect(api.getSwidgeStatus(SWAP_HASH)).rejects.toMatchObject({
        name: 'ProviderError', reason: 'NETWORK_ERROR', cause: { code: 'ECONNREFUSED' }
      })
    } finally {
      provider.destroy()
    }
  })

  it('requires an account for status lookup', async () => {
    const { api } = harness({ mode: 'none' })
    await expect(api.getSwidgeStatus(SWAP_HASH)).rejects.toMatchObject({ name: 'ProviderRequiredError', message: 'Status lookup requires a WDK EVM account connected to a provider.' })
  })

  it.each([{ chain_id: 1 }, { router_address: SENDER }])('rejects unexpected Fynd metadata %j as a provider error before listing tokens', async infoPatch => {
    const { api, state, fetchMock } = harness({ chainId: 8453 })
    state.infoPatch = infoPatch
    await expect(api.getSupportedTokens()).rejects.toMatchObject({ name: 'ProviderError', reason: 'INTERNAL_SERVER_ERROR' })
    expect(fetchMock.mock.calls.some(([url]) => url.includes('/tokens?'))).toBe(false)
  })

  it('filters token metadata, deduplicates native currency and excludes fromToken', async () => {
    const { api, state } = harness()
    state.tokens.push({ address: ZeroAddress, symbol: 'ETH', decimals: 18, quality: 100, tax: 0 })
    state.tokens.push({ address: USDT, symbol: 'TAX', decimals: 6, quality: 100, tax: 1 })
    const tokens = await api.getSupportedTokens({ fromChain: 'ethereum', toChain: 1 })
    expect(tokens.map(token => token.token)).toEqual([ZeroAddress, WETH])
    // Fynd routes any listed pair, so the pair-scoped list is every other token.
    expect((await api.getSupportedTokens({ fromToken: WETH.toUpperCase().replace('0X', '0x') })).map(token => token.token)).toEqual([ZeroAddress])
    expect((await api.getSupportedTokens({ fromToken: '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE' })).map(token => token.token)).toEqual([WETH])
    // An unlisted or malformed fromToken excludes nothing instead of throwing an undeclared error.
    expect((await api.getSupportedTokens({ fromToken: 'ETH' })).map(token => token.token)).toEqual([ZeroAddress, WETH])
  })

  it.each([
    { fromChain: 8453 }, { toChain: '8453' }, { fromChain: 'base', toChain: 1 }, { fromChain: 'ethereum', toChain: 'base' }
  ])('returns no tokens for another-chain hints %j without querying Fynd', async filters => {
    const { api, fetchMock } = harness({ mode: 'none' })
    await expect(api.getSupportedTokens(filters)).resolves.toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('uses inherited swap helpers and exposes their documented mixed-unit fee limitation', async () => {
    const { api } = harness()
    const legacy = { tokenIn: WETH, tokenOut: USDC, tokenInAmount: AMOUNT, minAmountOut: 1n }
    // beta.19 incorrectly sums 100 native units and 20 output-token units.
    await expect(api.quoteSwap(legacy)).resolves.toMatchObject({ fee: 120n, tokenInAmount: AMOUNT, tokenOutAmount: 19980n })
    await expect(api.swap(legacy)).resolves.toMatchObject({ hash: SWAP_HASH, tokenInAmount: AMOUNT, tokenOutAmount: 19980n })
  })

  it('rejects both inherited bridge paths without writing transactions', async () => {
    const { api, account } = harness()
    const bridge = { token: WETH, amount: AMOUNT, targetChain: 8453, recipient: RECEIVER }
    await expect(api.quoteBridge(bridge)).rejects.toMatchObject({ name: 'ValueError', message: 'Only swaps and discovery on the configured chain are supported.' })
    await expect(api.bridge(bridge)).rejects.toMatchObject({ name: 'ValueError', message: 'Set minAmountOut, in output-token base units, to execute a swap.' })
    expect(account.approve).not.toHaveBeenCalled()
    expect(account.sendTransaction).not.toHaveBeenCalled()
  })
})

describe('minimum output and signed deadline', () => {
  const quoteRequests = fetchMock => fetchMock.mock.calls
    .filter(([url]) => url.endsWith('/quote'))
    .map(([, request]) => JSON.parse(request.body).options.encoding_options)

  it.each([undefined, 0n])('requires a positive minAmountOut (%s) to execute, before any request', async minAmountOut => {
    const { api, account, fetchMock } = harness()
    const message = minAmountOut === undefined ? 'Set minAmountOut, in output-token base units, to execute a swap.' : 'minAmountOut is outside the supported range.'
    await expect(api.swidge({ ...options, minAmountOut })).rejects.toMatchObject({ name: 'ValueError', message })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(account.signTypedData).not.toHaveBeenCalled()
    await expect(api.quoteSwidge({ ...options, minAmountOut })).resolves.toMatchObject({ toTokenAmount: 19980n })
  })

  it('signs a zero-fee client parameter set whose deadline the router enforces', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_900_000_000_000)
    try {
      const { api, account, fetchMock } = harness({ config: { deadlineSeconds: 300 } })
      await api.swidge(options)
      expect(quoteRequests(fetchMock)).toEqual([{
        slippage: '0.005', transfer_type: 'transfer_from',
        client_fee_params: { bps: 0, receiver: SENDER, max_contribution: '0', deadline: 1_900_000_300, signature: '0x' }
      }])
      const [typed] = account.signTypedData.mock.calls[0]
      expect(typed.domain).toEqual({ name: 'TychoRouter', version: '1', chainId: 1, verifyingContract: CHAINS.ethereum.router })
      expect(typed.message).toMatchObject({ clientFeeBps: 0n, maxClientContribution: 0n, deadline: 1_900_000_300n, amountIn: AMOUNT })
      const sent = abi.parseTransaction({ data: account.sendTransaction.mock.calls[0][0].data }).args.clientFeeParams
      expect([sent[1].toLowerCase(), sent[3], sent[4]]).toEqual([SENDER, 1_900_000_300n, SIGNATURE])
      expect(account.quoteSendTransaction).toHaveBeenLastCalledWith(account.sendTransaction.mock.calls[0][0])
    } finally {
      vi.useRealTimers()
    }
  })

  it('signs again with a fresh deadline after approvals', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_900_000_000_000)
    try {
      const { api, account, state, fetchMock } = harness({ allowance: 0n })
      account.waitForTransaction.mockImplementation(async () => {
        vi.setSystemTime(1_900_000_030_000)
        state.allowance = AMOUNT
        return { finality: 'confirmed', success: true, fee: 10n }
      })
      await api.swidge(options)
      expect(quoteRequests(fetchMock).map(request => request.client_fee_params)).toEqual([
        { bps: 0, receiver: SENDER, max_contribution: '0', deadline: 1_900_000_120, signature: '0x' },
        { bps: 0, receiver: SENDER, max_contribution: '0', deadline: 1_900_000_150, signature: '0x' }
      ])
      expect(account.signTypedData.mock.calls.map(([typed]) => typed.message.deadline)).toEqual([1_900_000_120n, 1_900_000_150n])
      expect(account.signTypedData.mock.invocationCallOrder[1]).toBeGreaterThan(account.waitForTransaction.mock.invocationCallOrder[0])
    } finally {
      vi.useRealTimers()
    }
  })

  it('neither requests client-fee parameters nor signs for quotes', async () => {
    const { api, account, fetchMock } = harness()
    await api.quoteSwidge(options)
    expect(quoteRequests(fetchMock)[0]).not.toHaveProperty('client_fee_params')
    expect(account.signTypedData).not.toHaveBeenCalled()
  })

  it.each([
    ['ignores the requested client-fee parameters', 'ignoreClientFee', /client fee or signing/],
    ['omits the signature offset', 'omitOffset', /signature offset/]
  ])('refuses to send when Fynd %s', async (_name, flag, message) => {
    const { api, account, state } = harness()
    state[flag] = true
    await expect(api.swidge(options)).rejects.toMatchObject({ name: 'ProviderError', reason: 'INTERNAL_SERVER_ERROR', message })
    expect(account.sendTransaction).not.toHaveBeenCalled()
  })

  it('requires an account that can sign typed data to execute', async () => {
    const { api, account, fetchMock } = harness()
    delete account.signTypedData
    await expect(api.swidge(options)).rejects.toMatchObject({ name: 'AccountRequiredError', message: 'A writable ordinary WDK EVM account is required.' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reads Fynd metadata once per instance and retries after a failure', async () => {
    const { api, fetchMock } = harness()
    const infoCalls = () => fetchMock.mock.calls.filter(([url]) => url.endsWith('/info')).length
    fetchMock.mockRejectedValueOnce(new Error('network down'))
    await expect(api.quoteSwidge(options)).rejects.toMatchObject({ name: 'ProviderError', reason: 'NETWORK_ERROR' })
    await api.quoteSwidge(options)
    await api.swidge(options)
    expect(infoCalls()).toBe(2)
  })
})

describe('one execution per account', () => {
  it('refuses overlapping executions from the same account until the first returns', async () => {
    const { api, account, state } = harness({ allowance: 0n })
    let confirm
    account.waitForTransaction.mockImplementationOnce(id => new Promise(resolve => {
      confirm = () => {
        state.allowance = AMOUNT
        resolve({ hash: id, finality: 'confirmed', success: true, fee: 10n })
      }
    }))
    const first = api.swidge(options)
    await vi.waitFor(() => expect(confirm).toBeDefined())
    // A separate WDK account object for the same address shares its nonces.
    const sameAccount = new FyndSwidgeProtocol({ ...account }, { chainId: 1 })
    for (const protocol of [api, sameAccount]) {
      await expect(protocol.swidge(options)).rejects.toMatchObject({ name: 'SwidgeError', reason: 'EXECUTION_IN_PROGRESS' })
    }
    await expect(api.quoteSwidge(options)).resolves.toMatchObject({ toTokenAmount: 19980n })
    expect(account.approve).toHaveBeenCalledTimes(1)
    confirm()
    await expect(first).resolves.toMatchObject({ hash: SWAP_HASH })
    await expect(sameAccount.swidge(options)).resolves.toMatchObject({ hash: SWAP_HASH })
    expect(account.sendTransaction).toHaveBeenCalledTimes(2)
  })

  it('allows a new execution after one fails', async () => {
    const { api, account } = harness()
    account.sendTransaction.mockRejectedValueOnce(new Error('RPC unavailable'))
    await expect(api.swidge(options)).rejects.toMatchObject({ name: 'FyndExecutionError', reason: 'BROADCAST_OUTCOME_UNKNOWN' })
    await expect(api.swidge(options)).resolves.toMatchObject({ hash: SWAP_HASH })
  })
})

describe('self-hosted Fynd', () => {
  it('quotes and executes against a self-hosted instance at /v1 without an API key', async () => {
    const { api, fetchMock } = harness({ config: { selfHostedUrl: 'http://localhost:3000' } })
    await api.swidge(options)
    const paths = fetchMock.mock.calls.map(([url]) => new URL(url).pathname)
    expect(paths).toEqual(['/v1/info', '/v1/quote'])
    expect(fetchMock.mock.calls.every(([, request]) => !('Authorization' in request.headers))).toBe(true)
  })
})
