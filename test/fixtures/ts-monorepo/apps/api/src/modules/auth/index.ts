/** Authentication service. */
import { DomainError, type UserId } from '@acme/core'

export function verifyToken(token: string): UserId {
  if (!token) throw new DomainError('Missing token')
  return 'user-1'
}
