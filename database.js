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
const config = {
  connectionString: process.env.DATABASE_URL
}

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
