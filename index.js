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

export { default, default as FyndSwidgeProtocol } from './src/fynd-swidge.js'
export { FyndExecutionError } from './src/errors.js'
export { DisposalError, InvalidTokenError, MaximumFeeExceededError, NoSuchElementError, ProviderError, ProviderRequiredError, ValueError } from '@tetherto/wdk-wallet'
export { AccountRequiredError, ReadOnlyAccountRequiredError, SwidgeError, SwidgeErrorReason, SwidgeProtocol } from '@tetherto/wdk-wallet/protocols'
/** @typedef {import('./src/router.js').Chain} Chain */
/** @typedef {import('@tetherto/wdk-wallet/protocols').SwidgeStatusOptions} SwidgeStatusOptions */
/** @typedef {import('@tetherto/wdk-wallet/protocols').SwidgeStatusResult} SwidgeStatusResult */
/** @typedef {import('@tetherto/wdk-wallet/protocols').SwidgeStatus} SwidgeStatus */
/** @typedef {import('@tetherto/wdk-wallet/protocols').SwidgeSupportedChain} SwidgeSupportedChain */
/** @typedef {import('@tetherto/wdk-wallet/protocols').SwidgeSupportedToken} SwidgeSupportedToken */
/** @typedef {import('@tetherto/wdk-wallet/protocols').SwidgeSupportedTokensOptions} SwidgeSupportedTokensOptions */
/** @typedef {import('@tetherto/wdk-wallet/protocols').ISwidgeProtocol} ISwidgeProtocol */
/** @typedef {import('./src/fynd-swidge.js').FyndConfig} FyndConfig */
/** @typedef {import('./src/fynd-swidge.js').FyndSwidgeQuote} FyndSwidgeQuote */
/** @typedef {import('./src/fynd-swidge.js').FyndSwidgeResult} FyndSwidgeResult */
/** @typedef {import('./src/errors.js').FyndExecutionStage} FyndExecutionStage */
/** @typedef {import('@tetherto/wdk-wallet/protocols').SwidgeOptions} SwidgeOptions */
/** @typedef {import('@tetherto/wdk-wallet/protocols').SwidgeProtocolConfig} SwidgeProtocolConfig */
/** @typedef {import('@tetherto/wdk-wallet/protocols').SwidgeQuote} SwidgeQuote */
/** @typedef {import('@tetherto/wdk-wallet/protocols').SwidgeResult} SwidgeResult */
/** @typedef {import('@tetherto/wdk-wallet/protocols').SwidgeTransaction} SwidgeTransaction */
