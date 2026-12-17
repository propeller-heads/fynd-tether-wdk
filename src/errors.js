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

import { isError } from 'ethers'
import { SwidgeError, SwidgeErrorReason } from '@tetherto/wdk-wallet/protocols'

/**
 * ethers also reports rate limits as CALL_EXCEPTION. Check the node's message,
 * not ethers' own "missing revert data" message.
 * @param {unknown} error
 */
export function isRevert (error) {
  return isError(error, 'CALL_EXCEPTION') && (error.data != null || /revert/i.test(error.info?.error?.message))
}

/**
 * Where execution stopped. `approval`, `allowance reset` and `swap submission` send a
 * transaction; `approval confirmation` waits for one; `quote refresh` requotes after approvals.
 * @typedef {'approval' | 'allowance reset' | 'approval confirmation' | 'quote refresh' | 'swap submission'} FyndExecutionStage
 */

/** @param {FyndExecutionStage} stage @param {boolean} submissionUnknown @param {unknown} cause */
function swidgeReason (stage, submissionUnknown, cause) {
  if (submissionUnknown) return 'BROADCAST_OUTCOME_UNKNOWN'
  if (cause instanceof SwidgeError) return cause.reason
  if (isError(cause, 'INSUFFICIENT_FUNDS')) return SwidgeErrorReason.INSUFFICIENT_BALANCE
  if (isRevert(cause)) return 'EXECUTION_REVERTED'
  if (stage === 'approval confirmation' && cause instanceof Error && cause.name === 'TimeoutError') return 'APPROVAL_TIMEOUT'
  if (cause instanceof Error && cause.name === 'ProviderError') return 'PROVIDER_ERROR'
  return 'EXECUTION_FAILED'
}

/**
 * Execution failure with a reason, the original cause and transaction progress for reconciliation.
 */
export class FyndExecutionError extends SwidgeError {
  /**
   * @param {FyndExecutionStage} stage
   * @param {import('@tetherto/wdk-wallet/protocols').SwidgeTransaction[]} transactions
   * @param {boolean} submissionUnknown
   * @param {unknown} cause
   */
  constructor (stage, transactions, submissionUnknown, cause) {
    super(`Fynd execution stopped during ${stage}; inspect transaction progress before retrying.`, {
      reason: swidgeReason(stage, submissionUnknown, cause), cause
    })
    this.name = 'FyndExecutionError'
    /** @type {FyndExecutionStage} */
    this.stage = stage
    this.transactions = transactions.map(transaction => ({ ...transaction }))
    this.submissionUnknown = submissionUnknown
  }
}
