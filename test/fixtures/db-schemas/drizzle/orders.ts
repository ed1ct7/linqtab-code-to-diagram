import { integer, pgTable, primaryKey, serial, text } from 'drizzle-orm/pg-core'
import { users } from './users'

export const orders = pgTable('orders', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id),
  status: text('status').notNull(),
})

export const orderMembers = pgTable(
  'order_members',
  {
    orderId: integer('order_id').references(() => orders.id),
    userId: integer('user_id').references(() => users.id),
  },
  (t) => [primaryKey({ columns: [t.orderId, t.userId] })],
)
