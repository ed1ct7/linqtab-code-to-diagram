/** Core domain error and validation helpers. */
export class DomainError extends Error {}
export function assertPositive(n: number): number {
  if (n <= 0) throw new DomainError('Expected positive number')
  return n
}
export type UserId = string
