require('dotenv').config();
const { Pool } = require('pg');

// Get database url, or the separate connection parameters

if (!process.env.DATABASE_URL) {
  console.error('Error: Database configuration is incomplete. Please set DATABASE_URL in .env');
  process.exit(1);
}

// const config = process.env.DATABASE_URL
//   ? { connectionString: process.env.DATABASE_URL }
//   : {
//     user: process.env.PGUSER || 'postgres',
//     host: process.env.PGHOST || 'localhost',
//     database: process.env.PGDATABASE || 'power_analyzer',
//     port: process.env.PGPORT || 5432,
//   };
const config = { connectionString: process.env.DATABASE_URL };

const pool = new Pool(config);

// Create tables if they don't exist. One for the continuous measurements,
// and one for the test runs.
const createTablesQuery = `
CREATE TABLE IF NOT EXISTS test_runs(
  id SERIAL PRIMARY KEY,
  url TEXT NOT NULL,
  start_time TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  settings JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS measurements(
  id SERIAL PRIMARY KEY,
  test_run_id INTEGER REFERENCES test_runs(id) ON DELETE CASCADE,
  timestamp TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  power_mw FLOAT NOT NULL,
  current_ma FLOAT NOT NULL,
  voltage_v FLOAT NOT NULL
);

-- Added later, so older databases get them too. conditions holds the
-- system state at start and end of a run and the list of measured segments
-- (baseline / reference / site). measurements.segment links a sample to one
-- of those segments; older runs have NULL for both.
ALTER TABLE test_runs ADD COLUMN IF NOT EXISTS conditions JSONB;
ALTER TABLE measurements ADD COLUMN IF NOT EXISTS segment INTEGER;
CREATE INDEX IF NOT EXISTS measurements_run_segment_idx ON measurements(test_run_id, segment);
`;

async function initDB() {
  try {
    await pool.query(createTablesQuery);
    console.log('Database tables initialized successfully');
  } catch (err) {
    console.error('Error initializing database tables:', err);
    process.exit(1);
  }
}

module.exports = {
  query: (text, params) => pool.query(text, params),
  pool,
  initDB
};
