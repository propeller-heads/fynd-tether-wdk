// Copyright 2026 PropellerHeads AG

import { describe, expect, it } from 'vitest'
import { AbiCoder, Interface, MaxUint256, TypedDataEncoder, Wallet, ZeroAddress, concat, keccak256, toUtf8Bytes, verifyTypedData } from 'ethers'
import { CHAINS, clientFeeTypedData, insertSignature, validateTransaction } from '../src/router.js'

// Declare the deployed ABI independently so selector changes cannot alter fixtures.
const abi = new Interface([
  'function singleSwap(uint256 amountIn,address tokenIn,address tokenOut,uint256 expectedAmountOut,uint256 minAmountOut,address receiver,(uint32,address,uint256,uint256,bytes) clientFeeParams,bytes swaps)',
  'function sequentialSwap(uint256 amountIn,address tokenIn,address tokenOut,uint256 expectedAmountOut,uint256 minAmountOut,address receiver,(uint32,address,uint256,uint256,bytes) clientFeeParams,bytes swaps)',
  'function splitSwap(uint256 amountIn,address tokenIn,address tokenOut,uint256 expectedAmountOut,uint256 minAmountOut,uint256 nTokens,address receiver,(uint32,address,uint256,uint256,bytes) clientFeeParams,bytes swaps)'
])
const sender = '0xcd09f75e2bf2a4d11f3ab23f1389fcc1621c0cc2'
const weth = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2'
const usdc = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
const RECEIVER_ROUTER_SIGNER = '0x9999999999999999999999999999999999999999'
const routerNative = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
const placeholder = '0x' + '00'.repeat(65)
const deadline = 1_900_000_000n
const clientFee = { receiver: sender, deadline }
const invalidTransaction = message => expect.objectContaining({ name: 'ProviderError', reason: 'INTERNAL_SERVER_ERROR', message: expect.stringMatching(message) })

function fixture (method = 'singleSwap', overrides = {}, chain = CHAINS.ethereum) {
  const intent = {
    amountIn: 10n ** 18n, tokenIn: weth, tokenOut: usdc,
    expectedAmountOut: 2_000_000_000n, minAmountOut: 1_990_000_000n,
    receiver: sender, nTokens: 3n,
    clientFeeParams: [0n, ZeroAddress, 0n, MaxUint256, '0x'], swaps: '0x1234',
    ...overrides
  }
  const args = [intent.amountIn, intent.tokenIn, intent.tokenOut, intent.expectedAmountOut, intent.minAmountOut]
  if (method === 'splitSwap') args.push(intent.nTokens)
  args.push(intent.receiver, intent.clientFeeParams, intent.swaps)
  const quote = {
    amountIn: 10n ** 18n, grossOutput: 2_000_000_000n, minimum: 1_990_000_000n, clientFee: 0n,
    transaction: { to: chain.router, value: 0n, data: abi.encodeFunctionData(method, args) }
  }
  const request = { tokenIn: weth, tokenOut: usdc, amountIn: 10n ** 18n, recipient: sender }
  return { quote, request, chain }
}
function validate ({ quote, request, chain }, fee, jit) {
  return validateTransaction(quote, request, chain, fee, jit)
}
// Calldata as Fynd encodes it for execution: zero-fee params naming the sender, with a placeholder.
function unsigned (method = 'singleSwap', overrides = {}, receiver = sender) {
  const marker = '0x' + 'cd'.repeat(65)
  const test = fixture(method, { clientFeeParams: [0n, receiver, 0n, deadline, marker], ...overrides })
  const { data } = test.quote.transaction
  test.offset = (data.indexOf(marker.slice(2)) - 2) / 2
  test.quote.transaction.data = data.replace(marker.slice(2), placeholder.slice(2))
  return test
}

describe('router call validation', () => {
  it.each([
    ['singleSwap', '0x0c1a0ee7'], ['sequentialSwap', '0x3c226834'], ['splitSwap', '0xfe745a0f']
  ])('accepts the verified %s selector and a trailing Fynd watermark', (method, selector) => {
    const test = fixture(method)
    expect(test.quote.transaction.data.slice(0, 10)).toBe(selector)
    test.quote.transaction.data += '66796e642f302e3130372e31'
    expect(validate(test)).toEqual(test.quote.transaction)
  })

  it.each(Object.values(CHAINS).filter(chain => chain.id !== 1))('uses the $name router only on its chain', chain => {
    const test = fixture('singleSwap', {}, chain)
    expect(validate(test).to).toBe(chain.router)
    expect(() => validateTransaction(test.quote, test.request, CHAINS.ethereum)).toThrow(invalidTransaction(/router/))
  })

  it('accepts the FyndJITRouter destination only in JIT router mode on Ethereum', () => {
    const test = fixture('splitSwap')
    test.quote.transaction.to = '0x7E67F82476BB4BD4C5078F63E5A588DFD9CDD91E'
    expect(() => validate(test)).toThrow(expect.objectContaining({ name: 'SwidgeError', reason: 'UNSUPPORTED_ROUTER' }))
    expect(validate(test, undefined, true).to).toBe('0x7e67f82476bb4bd4c5078f63e5a588dfd9cdd91e')
    expect(() => validateTransaction(test.quote, test.request, CHAINS.base, undefined, true)).toThrow(invalidTransaction(/router or recipient/))
  })

  it('returns only the transaction fields that WDK should sign', () => {
    const test = fixture()
    test.quote.transaction.nonce = 999n
    test.quote.transaction.from = usdc
    expect(Object.keys(validate(test))).toEqual(['to', 'value', 'data'])
  })

  it('requires the native input value and maps the Fynd native alias', () => {
    const test = fixture('singleSwap', { tokenIn: routerNative })
    test.request.tokenIn = ZeroAddress
    test.quote.transaction.value = test.request.amountIn
    expect(validate(test).value).toBe(test.request.amountIn)
    test.quote.transaction.value--
    expect(() => validate(test)).toThrow(invalidTransaction(/native value/))
  })

  it('accepts native output and never sends native value for ERC20 input', () => {
    const test = fixture('sequentialSwap', { tokenOut: routerNative })
    test.request.tokenOut = routerNative
    expect(validate(test).value).toBe(0n)
    test.quote.transaction.value = 1n
    expect(() => validate(test)).toThrow(invalidTransaction(/native value/))
  })

  it.each([
    ['amountIn', 1n], ['tokenIn', usdc], ['tokenOut', weth],
    ['expectedAmountOut', 1_999_999_999n], ['minAmountOut', 1_989_999_999n], ['receiver', usdc]
  ])('rejects mismatching %s before signing', (field, value) => {
    expect(() => validate(fixture('singleSwap', { [field]: value }))).toThrow(invalidTransaction(/calldata does not match/))
  })

  it('does not accept the zero-address token in router calldata', () => {
    const test = fixture('singleSwap', { tokenIn: ZeroAddress })
    test.request.tokenIn = ZeroAddress
    test.quote.transaction.value = test.request.amountIn
    expect(() => validate(test)).toThrow(invalidTransaction(/calldata does not match/))
  })

  it.each([
    ['the router, which credits a vault balance', CHAINS.ethereum.router],
    ['FyndJITRouter, which cannot pay out', CHAINS.ethereum.jitRouter]
  ])('rejects %s as recipient', (_name, recipient) => {
    const test = fixture('singleSwap', { receiver: recipient })
    test.request.recipient = recipient
    expect(() => validate(test)).toThrow(invalidTransaction(/recipient/))
  })

  it('rejects the zero recipient', () => {
    const test = fixture('singleSwap', { receiver: ZeroAddress })
    test.request.recipient = ZeroAddress
    expect(() => validate(test)).toThrow(invalidTransaction(/recipient/))
  })

  it.each([
    [1n, ZeroAddress, 0n, MaxUint256, '0x'],
    [0n, ZeroAddress, 1n, MaxUint256, '0x']
  ])('rejects a nonzero client fee in quotes %#', (...clientFeeParams) => {
    expect(() => validate(fixture('singleSwap', { clientFeeParams }))).toThrow(invalidTransaction(/client fee or signing/))
  })

  it('accepts quote calldata with server-chosen zero-fee parameters, which is never sent', () => {
    const signedByServer = [0n, RECEIVER_ROUTER_SIGNER, 0n, deadline, '0x' + '11'.repeat(65)]
    expect(() => validate(fixture('singleSwap', { clientFeeParams: signedByServer }))).not.toThrow()
  })

  it('accepts execution calldata with the requested receiver, deadline and placeholder', () => {
    const test = unsigned()
    expect(validate(test, clientFee)).toEqual(test.quote.transaction)
  })

  it.each([
    ['a zero receiver', { clientFeeParams: [0n, ZeroAddress, 0n, MaxUint256, '0x'] }],
    ['another receiver', { clientFeeParams: [0n, usdc, 0n, deadline, placeholder] }],
    ['a different deadline', { clientFeeParams: [0n, sender, 0n, deadline + 1n, placeholder] }],
    ['a filled signature', { clientFeeParams: [0n, sender, 0n, deadline, '0x' + '11'.repeat(65)] }],
    ['a short placeholder', { clientFeeParams: [0n, sender, 0n, deadline, '0x'] }],
    ['a nonzero fee', { clientFeeParams: [1n, sender, 0n, deadline, placeholder] }]
  ])('rejects execution calldata with %s', (_name, overrides) => {
    expect(() => validate(fixture('singleSwap', overrides), clientFee)).toThrow(invalidTransaction(/client fee or signing/))
  })


  it.each([
    ['amountIn', 2n], ['grossOutput', 0n], ['minimum', 0n], ['minimum', 2_000_000_001n], ['clientFee', 1n]
  ])('rejects inconsistent quote %s', (field, value) => {
    const test = fixture()
    test.quote[field] = value
    expect(() => validate(test)).toThrow(invalidTransaction(/quote amounts or unsupported client fee/))
  })

  it.each(['0x', '0x123', '0x00000000', '0x631eecea', '0x0c1a0ee7', '0xgg123456'])('rejects unusable calldata %s', data => {
    const test = fixture()
    test.quote.transaction.data = data
    expect(() => validate(test)).toThrow(invalidTransaction(/calldata|unsupported router method/))
  })

  it('reports invalid calldata with a safe WDK reason', () => {
    const test = fixture()
    test.quote.transaction.data = '0x0c1a0ee7' + 'ff'.repeat(100)
    try {
      validate(test)
      throw new Error('validation unexpectedly passed')
    } catch (error) {
      expect(error).toMatchObject({ name: 'ProviderError', reason: 'INTERNAL_SERVER_ERROR' })
      expect(error.message).not.toContain(test.quote.transaction.data)
    }
  })

  it('rejects an invalid destination address', () => {
    const test = fixture()
    test.quote.transaction.to = 'broken'
    expect(() => validate(test)).toThrow(invalidTransaction(/address/))
  })

  it('rejects empty routes and split routes with no token graph', () => {
    expect(() => validate(fixture('singleSwap', { swaps: '0x' }))).toThrow(invalidTransaction(/route/))
    expect(() => validate(fixture('splitSwap', { nTokens: 0n }))).toThrow(invalidTransaction(/route/))
  })
})

// Unmodified Rust-generated fixture from tycho-execution 0.423.0,
// contracts/test/assets/calldata.txt, test_sequential_swap_strategy_encoder_transfer_from.
it('accepts the upstream Rust encoder fixture without local re-encoding', () => {
  const transaction = { to: CHAINS.ethereum.router, value: 0n, data: '0x3c2268340000000000000000000000000000000000000000000000000de0b6b3a7640000000000000000000000000000c02aaa39b223fe8d0a0e5c4f27ead9083c756cc2000000000000000000000000a0b86991c6218b36c1d19d4a2e9eb0ce3606eb4800000000000000000000000000000000000000000000000000000000018f61ec0000000000000000000000000000000000000000000000000000000001876515000000000000000000000000cd09f75e2bf2a4d11f3ab23f1389fcc1621c0cc2000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000001c0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff00000000000000000000000000000000000000000000000000000000000000a0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000a400505615deb798bb3e4dfa0139dfa1b3d433cc23b72fbb2b8038a1640196fbe3e38816f3e67cba72d940c02aaa39b223fe8d0a0e5c4f27ead9083c756cc22260fac5e5542a773aa44fbcfedf7c193bc2c59900505615deb798bb3e4dfa0139dfa1b3d433cc23b72f004375dff511095cc5a197a54140a24efef3a4162260fac5e5542a773aa44fbcfedf7c193bc2c599a0b86991c6218b36c1d19d4a2e9eb0ce3606eb4800000000000000000000000000000000000000000000000000000000' }
  expect(validateTransaction({ amountIn: 10n ** 18n, grossOutput: 26173932n, minimum: 25650453n, clientFee: 0n, transaction },
    { tokenIn: weth, tokenOut: usdc, amountIn: 10n ** 18n, recipient: sender }, CHAINS.ethereum)).toEqual(transaction)
})

describe('client-fee signing', () => {
  const wallet = new Wallet('0x' + '01'.repeat(32))
  const signer = { receiver: wallet.address.toLowerCase(), deadline }
  const owned = () => unsigned('singleSwap', {}, signer.receiver)

  it('hashes exactly what TychoRouterV3._verifyClientSignature hashes', () => {
    const test = unsigned('splitSwap')
    const typed = clientFeeTypedData(validate(test, clientFee), CHAINS.base)
    // Independent re-implementation of the contract's digest, field by field.
    const coder = AbiCoder.defaultAbiCoder()
    const typeHash = keccak256(toUtf8Bytes(
      'ClientFee(uint32 clientFeeBps,address clientFeeReceiver,uint256 maxClientContribution,uint256 deadline,' +
      'uint256 amountIn,address tokenIn,address tokenOut,uint256 expectedAmountOut,uint256 minAmountOut,address receiver,bytes swaps)'
    ))
    const structHash = keccak256(coder.encode(
      ['bytes32', 'uint32', 'address', 'uint256', 'uint256', 'uint256', 'address', 'address', 'uint256', 'uint256', 'address', 'bytes32'],
      [typeHash, 0n, sender, 0n, deadline, 10n ** 18n, weth, usdc, 2_000_000_000n, 1_990_000_000n, sender, keccak256('0x1234')]
    ))
    const domainSeparator = keccak256(coder.encode(
      ['bytes32', 'bytes32', 'bytes32', 'uint256', 'address'],
      [keccak256(toUtf8Bytes('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)')),
        keccak256(toUtf8Bytes('TychoRouter')), keccak256(toUtf8Bytes('1')), 8453n, CHAINS.base.router]
    ))
    const digest = keccak256(concat(['0x1901', domainSeparator, structHash]))
    const signature = wallet.signingKey.sign(digest).serialized
    expect(verifyTypedData(typed.domain, typed.types, typed.message, signature)).toBe(wallet.address)
  })

  it('signs a FyndJITRouter swap under the domain separator FyndJITRouter verifies', () => {
    const test = unsigned('sequentialSwap')
    test.quote.transaction.to = CHAINS.ethereum.jitRouter
    const typed = clientFeeTypedData(validate(test, clientFee, true), CHAINS.ethereum)
    // FyndJITRouter.ROUTER_DOMAIN_SEPARATOR() on Ethereum, read at block 26536717.
    expect(TypedDataEncoder.hashDomain(typed.domain))
      .toBe('0xc2f21a2d42edc3ef7534e37e982274b3f7beab5655f3519c87dea30bc8b70d02')
  })

  it('writes a wallet signature over the placeholder and keeps the watermark', async () => {
    const test = owned()
    test.quote.transaction.data += '66796e64'
    const transaction = validate(test, signer)
    const typed = clientFeeTypedData(transaction, CHAINS.ethereum)
    const signature = await wallet.signTypedData(typed.domain, typed.types, typed.message)
    const signed = insertSignature(transaction, test.offset, signature)
    const expectedSignature = '0x5cab0c22f736889f105b82630e30ae459a5975e06aadf032a33263aa85a2478e724b0bda1370d0b7a6ad6b78cccdb20f4e911d7af54a2b82959a86e0b0c47e111c'
    expect(signed.data).toBe(abi.encodeFunctionData('singleSwap', [10n ** 18n, weth, usdc, 2_000_000_000n, 1_990_000_000n,
      sender, [0n, signer.receiver, 0n, deadline, expectedSignature], '0x1234']) + '66796e64')
    const decoded = abi.parseTransaction({ data: signed.data }).args
    expect(decoded.clientFeeParams[4]).toBe(signature.toLowerCase())
    expect(verifyTypedData(typed.domain, typed.types, typed.message, decoded.clientFeeParams[4])).toBe(wallet.address)
  })

  it.each([
    ['a missing offset', () => undefined],
    ['an offset off by one byte', test => test.offset + 1],
    ['an offset into another field', () => 4]
  ])('rejects %s', (_name, offsetOf) => {
    const test = owned()
    const transaction = validate(test, signer)
    expect(() => insertSignature(transaction, offsetOf(test), '0x' + 'ab'.repeat(65))).toThrow(invalidTransaction(/signature offset/))
  })

  it.each([undefined, '0x', '0x' + 'ab'.repeat(64), '0x' + 'zz'.repeat(65)])('rejects wallet signature %s', signature => {
    const test = owned()
    expect(() => insertSignature(validate(test, signer), test.offset, signature)).toThrow(expect.objectContaining({ name: 'ValueError', message: 'WDK returned an invalid client-fee signature.' }))
  })
})
