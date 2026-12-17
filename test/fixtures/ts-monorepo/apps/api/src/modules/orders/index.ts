/** Orders module depending on auth and core. */
import { assertPositive } from '@acme/core'
import { verifyToken } from '../auth/index'
import type { UserId } from '@acme/core'

export function createOrder(token: string, amount: number) {
  const userId: UserId = verifyToken(token)
  return { userId, amount: assertPositive(amount) }
}
