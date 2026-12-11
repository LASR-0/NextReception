import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

// The dashboard's dev server and build. In development there's no Caddy and
// no SSO, so the dev server's proxy forwards /api to the local API and adds
// what Caddy would: the identity headers, for the person named in
// .env.local (decision D23), and the API's proxy secret (D24). Only the dev server does this: a production build has no
// proxy, and the API has no development-only sign-in of its own.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ".", "DEV_");
  const target = env.DEV_API_URL ?? "http://localhost:3000";
  const secret: Record<string, string> = {};
  if (env.DEV_PROXY_SECRET) {
    secret["X-Proxy-Secret"] = env.DEV_PROXY_SECRET;
  }
  const headers: Record<string, string> = { ...secret };
  if (env.DEV_SIGNED_IN_EMAIL) {
    headers[env.DEV_AUTH_EMAIL_HEADER ?? "X-User-Email"] =
      env.DEV_SIGNED_IN_EMAIL;
  }
  if (env.DEV_SIGNED_IN_NAME) {
    headers[env.DEV_AUTH_NAME_HEADER ?? "X-User-Name"] = env.DEV_SIGNED_IN_NAME;
  }

  return {
    plugins: [react()],
    server: {
      port: 5173,
      strictPort: true,
      proxy: {
        "/api": { target, headers },
        // The pages behind the links in emails (brief 4): no sign-in, as
        // Caddy lets them through, so only the secret.
        "/links": { target, headers: secret },
      },
    },
  };
});
