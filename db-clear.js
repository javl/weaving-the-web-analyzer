require('dotenv').config();
const { Pool } = require('pg');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

(async () => {
  try {
    await pool.query('DROP TABLE IF EXISTS measurements, test_runs CASCADE;');
    console.log('Tables dropped successfully.');
  } catch (err) {
    console.error('Failed to drop tables:', err.message);
    process.exit(1);
  } finally {
    await pool.end();
  }
})();
