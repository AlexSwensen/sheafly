import { customType, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

const nocaseText = customType<{ data: string }>({ dataType: () => 'text COLLATE NOCASE' });

export const user = sqliteTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: nocaseText('email').notNull().unique(),
  emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
  image: text('image'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
});
