import { createApp } from './app.js';
import { env } from './env.js';

const app = createApp();

app.listen(env.PORT, () => {
  // Never log secrets or DATABASE_URL
  console.log(`Twiggy Genie listening on ${env.APP_URL} (port ${env.PORT}, env=${env.NODE_ENV})`);
});

