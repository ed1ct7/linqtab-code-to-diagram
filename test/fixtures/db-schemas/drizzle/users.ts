import { pgTable, serial, text } from 'drizzle-orm/pg-core'

/** Registered users. */
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  email: text('email').notNull(),
})
