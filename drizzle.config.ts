import { config } from 'dotenv'
import { defineConfig } from 'drizzle-kit'

config({ path: ['.env.local', '.env'], quiet: true })

const databaseUrl = process.env.DATABASE_URL_UNPOOLED
if (!databaseUrl) {
  throw new Error('DATABASE_URL_UNPOOLED is required to run Drizzle Kit')
}

export default defineConfig({
  schema: './src/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    url: databaseUrl,
  },
})
