import { config } from 'dotenv'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'

config({ path: ['.env.local', '.env'], quiet: true })

const connectionString = process.env.DATABASE_URL
if (!connectionString) throw new Error('DATABASE_URL is required to connect to Postgres')

export const pool = new Pool({ connectionString })

pool.on('error', (error) => {
  console.error('Postgres pool error:', error.message)
})

export const db = drizzle(pool)
