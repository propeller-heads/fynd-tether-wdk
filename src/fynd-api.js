// Copyright 2026 PropellerHeads AG
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { ProviderError, ProviderErrorReason, ValueError } from '@tetherto/wdk-wallet'
import { SwidgeError } from '@tetherto/wdk-wallet/protocols'

/**
 * @typedef {object} FyndOrder
 * @property {string} tokenIn
 * @property {string} tokenOut
 * @property {bigint} amountIn
 * @property {string} sender
 * @property {string} receiver
 *
 * @typedef {object} ValuationQuote
 * @property {bigint} amountIn
 * @property {bigint} grossOutput
 * @property {bigint} gas
 * @property {bigint | undefined} gasPrice
 * @property {number | undefined} priceImpact - Decimal fraction (0.01 is 1%).
 *
 * @typedef {ValuationQuote & {
 *   routerFee: bigint, clientFee: bigint, minimum: bigint,
 *   transaction: {to: string, data: string, value: bigint},
 *   signatureOffset: number | undefined
 * }} EncodedQuote
 *
 * @typedef {object} FyndToken
 * @property {string} address
 * @property {string} symbol
 * @property {number} decimals
 */

// Fynd order failures. no_route_found and insufficient_liquidity have no SwidgeErrorReason yet;
// these reasons are proposed to WDK (README errors).
const QUOTE_FAILURES = Object.freeze({
  timeout: { ErrorType: ProviderError, reason: ProviderErrorReason.REQUEST_TIMEOUT },
  not_ready: { ErrorType: ProviderError, reason: ProviderErrorReason.REQUEST_TIMEOUT },
  encoding_failed: { ErrorType: ProviderError, reason: ProviderErrorReason.INTERNAL_SERVER_ERROR },
  price_check_failed: { ErrorType: ProviderError, reason: ProviderErrorReason.INTERNAL_SERVER_ERROR },
  no_route_found: { ErrorType: SwidgeError, reason: 'NO_ROUTE_FOUND' },
  insufficient_liquidity: { ErrorType: SwidgeError, reason: 'INSUFFICIENT_LIQUIDITY' }
})
const MAX_UINT256 = (1n << 256n) - 1n
const HOSTED_URL = 'https://fynd-api.propellerheads.xyz'

/** @param {string} field @param {unknown} [cause] */
function malformed (field, cause) {
  return new ProviderError(`Fynd returned invalid ${field}.`, {
    reason: ProviderErrorReason.INTERNAL_SERVER_ERROR, cause
  })
}

/** @param {unknown} value @param {string} field @returns {Record<string, unknown>} */
function object (value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw malformed(field)
  return /** @type {Record<string, unknown>} */ (value)
}

/** @param {unknown} value @param {string} field */
function uint (value, field) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,77})$/.test(value)) throw malformed(field)
  const result = BigInt(value)
  if (result > MAX_UINT256) throw malformed(field)
  return result
}

/** @param {unknown} value @param {string} field */
function integer (value, field) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw malformed(field)
  return value
}

/** @param {unknown} value @param {string} field */
function address (value, field) {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(value)) throw malformed(field)
  return value.toLowerCase()
}

/** Fynd API client for the hosted gateway or a self-hosted Fynd. WDK signs and submits transactions. */
export class FyndApi {
  #baseUrl
  #apiKey
  #timeoutMs
  #jitRouter

  /**
   * The hosted gateway (or a proxy in front of it) serves each chain at `/v1/{chain}`;
   * a self-hosted Fynd serves its one chain at `/v1` without authentication.
   * @param {{baseUrl?: string, selfHostedUrl?: string, apiKey?: string, chain: string, timeoutMs?: number,
   *   jitRouter?: boolean}} config
   */
  constructor ({ baseUrl, selfHostedUrl, apiKey, chain, timeoutMs = 10000, jitRouter = false }) {
    if (selfHostedUrl !== undefined && (baseUrl !== undefined || apiKey !== undefined)) {
      throw new ValueError('selfHostedUrl cannot be combined with baseUrl or apiKey.')
    }
    const name = selfHostedUrl === undefined ? 'baseUrl' : 'selfHostedUrl'
    let url
    try { url = new URL(selfHostedUrl ?? baseUrl ?? HOSTED_URL) } catch { throw new ValueError(`${name} must be a valid HTTPS URL.`) }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
        url.username || url.password || url.search || url.hash) {
      throw new ValueError(`${name} must use HTTPS without credentials, query or fragment (HTTP is allowed on localhost).`)
    }
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) {
      throw new ValueError('timeoutMs must be a positive 32-bit integer.')
    }
    if (apiKey !== undefined && (typeof apiKey !== 'string' || !/^[!-~]+$/.test(apiKey))) {
      throw new ValueError('apiKey must be a nonempty printable ASCII token without whitespace.')
    }
    this.#baseUrl = `${url.href.replace(/\/$/, '')}/v1${selfHostedUrl === undefined ? `/${chain}` : ''}`
    this.#apiKey = apiKey
    this.#timeoutMs = timeoutMs
    // A self-hosted Fynd reads x-jit-router from the caller. The hosted gateway sets it per API key
    // and drops the client's, so only a self-hosted Fynd gets it.
    this.#jitRouter = selfHostedUrl !== undefined && jitRouter
  }

  /** @returns {Promise<{chainId: number, routerAddress: string | null}>} */
  async info () {
    const info = object(await this.#request('/info'), 'instance metadata')
    return {
      chainId: integer(info.chain_id, 'chain ID'),
      routerAddress: info.router_address === null ? null : address(info.router_address, 'router address')
    }
  }

  /**
   * @overload
   * @param {FyndOrder} order
   * @param {{encode: false}} options
   * @returns {Promise<ValuationQuote>}
   */
  /**
   * @overload
   * @param {FyndOrder} order
   * @param {{slippage: string, clientFee?: import('./router.js').ClientFee, encode?: true}} options
   * @returns {Promise<EncodedQuote>}
   */
  /**
   * With `clientFee`, Fynd encodes zero-fee client parameters for that receiver and deadline,
   * leaving a signature placeholder at the returned `signatureOffset`.
   * @param {FyndOrder} order
   * @param {{slippage?: string, clientFee?: import('./router.js').ClientFee, encode?: boolean}} options
   * @returns {Promise<EncodedQuote | ValuationQuote>}
   */
  async quote (order, { slippage, clientFee, encode = true }) {
    /** @type {Record<string, unknown>} */
    const encoding = { slippage, transfer_type: 'transfer_from' }
    if (clientFee) {
      encoding.client_fee_params = {
        bps: 0, receiver: clientFee.receiver, max_contribution: '0',
        deadline: Number(clientFee.deadline), signature: '0x'
      }
    }
    const request = {
      orders: [{
        token_in: order.tokenIn, token_out: order.tokenOut, amount: order.amountIn.toString(),
        side: 'sell', sender: order.sender, receiver: order.receiver
      }],
      options: encode ? { encoding_options: encoding } : {}
    }
    const response = object(await this.#request('/quote', request), 'quote response')
    if (!Array.isArray(response.orders) || response.orders.length !== 1) throw malformed('quote order count')
    const quote = object(response.orders[0], 'quote order')
    if (typeof quote.status === 'string' && Object.hasOwn(QUOTE_FAILURES, quote.status)) {
      const { ErrorType, reason } = QUOTE_FAILURES[/** @type {keyof typeof QUOTE_FAILURES} */ (quote.status)]
      throw new ErrorType(`Fynd quote failed: ${quote.status}.`, { reason })
    }
    if (quote.status !== 'success') throw malformed('quote status')
    const amountIn = uint(quote.amount_in, 'quote input amount')
    if (amountIn !== order.amountIn) throw malformed('quote input amount (does not match request)')
    const grossOutput = uint(quote.amount_out, 'quote output amount')
    if (grossOutput === 0n) throw malformed('quote output amount')
    let priceImpact
    if (quote.price_impact_bps !== undefined && quote.price_impact_bps !== null) {
      if (typeof quote.price_impact_bps !== 'number' || !Number.isInteger(quote.price_impact_bps) ||
          quote.price_impact_bps < -2147483648 || quote.price_impact_bps > 2147483647) throw malformed('price impact')
      priceImpact = quote.price_impact_bps / 10000
    }
    const result = {
      amountIn, grossOutput, gas: uint(quote.gas_estimate, 'gas estimate'),
      gasPrice: quote.gas_price == null ? undefined : uint(quote.gas_price, 'gas price'), priceImpact
    }
    if (!encode) return result
    const fees = object(quote.fee_breakdown, 'fee breakdown')
    const routerFee = uint(fees.router_fee, 'router fee')
    const clientFeeAmount = uint(fees.client_fee, 'client fee')
    const minimum = uint(fees.min_amount_received, 'minimum received')
    const maxSlippage = uint(fees.max_slippage, 'maximum slippage')
    if (routerFee + clientFeeAmount + minimum + maxSlippage !== grossOutput) throw malformed('fee arithmetic')
    const transaction = object(quote.transaction, 'encoded transaction')
    if (typeof transaction.data !== 'string' || !/^0x(?:[0-9a-fA-F]{2}){4,}$/.test(transaction.data)) {
      throw malformed('transaction calldata')
    }
    return {
      ...result, routerFee, clientFee: clientFeeAmount, minimum,
      transaction: {
        to: address(transaction.to, 'transaction destination'), data: transaction.data,
        value: uint(transaction.value, 'transaction value')
      },
      signatureOffset: transaction.client_fee_signature_offset == null
        ? undefined
        : integer(transaction.client_fee_signature_offset, 'client-fee signature offset')
    }
  }

  /** Returns complete single-block metadata filtered to quality 100/tax 0. @returns {Promise<FyndToken[]>} */
  async tokens () {
    const deadline = Date.now() + this.#timeoutMs
    /** @type {FyndToken[]} */
    const tokens = []
    const seen = new Set()
    let offset = 0
    let expectedBlock
    let expectedTotal
    do {
      const page = object(await this.#request(`/tokens?limit=1000&offset=${offset}`, undefined, deadline), 'token page')
      const total = integer(page.total, 'token total')
      const block = integer(page.block, 'token block')
      if (expectedBlock !== undefined && (block !== expectedBlock || total !== expectedTotal)) {
        throw new ProviderError('Fynd token list changed during pagination; request the list again.', {
          reason: ProviderErrorReason.INTERNAL_SERVER_ERROR
        })
      }
      expectedBlock = block
      expectedTotal = total
      if (!Array.isArray(page.tokens) || page.tokens.length > 1000 || offset + page.tokens.length > total ||
          (offset < total && page.tokens.length === 0)) throw malformed('token pagination')
      for (const entry of page.tokens) {
        const token = object(entry, 'token metadata')
        const tokenAddress = address(token.address, 'token address')
        if (seen.has(tokenAddress)) throw malformed('duplicate token across pages')
        seen.add(tokenAddress)
        const quality = integer(token.quality, 'token quality')
        const tax = integer(token.tax, 'token tax')
        const decimals = integer(token.decimals, 'token decimals')
        if (decimals > 255 || typeof token.symbol !== 'string') throw malformed('token metadata')
        if (quality === 100 && tax === 0) tokens.push({ address: tokenAddress, symbol: token.symbol, decimals })
      }
      offset += page.tokens.length
    } while (offset < expectedTotal)
    return tokens
  }

  /** @param {string} path @param {unknown} [body] @param {number} [deadline] @returns {Promise<unknown>} */
  async #request (path, body, deadline = Date.now() + this.#timeoutMs) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new ProviderError('Fynd request timed out.', { reason: ProviderErrorReason.REQUEST_TIMEOUT })
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), remaining)
    try {
      const response = await fetch(`${this.#baseUrl}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(this.#apiKey === undefined ? {} : { Authorization: this.#apiKey }),
          ...(this.#jitRouter ? { 'x-jit-router': 'true' } : {})
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error', signal: controller.signal
      })
      // Body reads share the deadline. Omit HTTP error bodies, which can echo the API key. A
      // JSON.parse cause quotes at most about 20 characters of a 2xx body, around the parse error.
      const text = await response.text()
      if (Date.now() >= deadline) {
        throw new ProviderError('Fynd request timed out.', { reason: ProviderErrorReason.REQUEST_TIMEOUT })
      }
      if (!response.ok) {
        const reason = response.status === 401 ? ProviderErrorReason.UNAUTHORIZED
          : response.status === 403 ? ProviderErrorReason.FORBIDDEN
            : response.status === 408 || response.status === 504 ? ProviderErrorReason.REQUEST_TIMEOUT
              : ProviderErrorReason.INTERNAL_SERVER_ERROR
        throw new ProviderError(`Fynd HTTP request failed (${response.status}).`, { reason })
      }
      try { return JSON.parse(text) } catch (error) { throw malformed('JSON response', error) }
    } catch (error) {
      if (error instanceof ProviderError) throw error
      // Node and Bare fetch causes carry the failure (refused, DNS, TLS, redirect, reset), not request
      // headers or proxy credentials; baseUrl cannot embed credentials.
      throw new ProviderError(controller.signal.aborted ? 'Fynd request timed out.' : 'Fynd network request failed.', {
        reason: controller.signal.aborted ? ProviderErrorReason.REQUEST_TIMEOUT : ProviderErrorReason.NETWORK_ERROR,
        cause: error
      })
    } finally {
      clearTimeout(timer)
      controller.abort()
    }
  }
}
