/** 1venue entrypoint (Docker and npm start). */
const fs = require('node:fs');
const path = require('node:path');

const envFile = path.join(__dirname, '.env');
// Test servers get only their explicit fixture environment, never local credentials.
if (process.env.NODE_ENV !== 'test' && fs.existsSync(envFile)) process.loadEnvFile(envFile);

require('./src').start().catch((err) => {
  console.error('[FATAL] 1venue failed to start:', err);
  process.exit(1);
});
