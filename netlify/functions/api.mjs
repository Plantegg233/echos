/* Netlify Functions v2 adapter for the Echos online-login backend.
   Netlify invokes a v2 function with (Request, Context); our shared handler
   takes (Request, env). Inject process.env (and context.env when present) so
   ECHOS_SESSION_SECRET is read at runtime. */
import handler from '../../serverless/netease-api.mjs';

export const config = {
  path: '/api/*',
};

export default async function api(request, context) {
  const env = { ...process.env, ...(context && context.env ? context.env : {}) };
  return handler(request, env);
}
