import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In dev, the dashboard runs on :5173 and proxies /api to the FastAPI server on :8000.
// In production, FastAPI serves the built dashboard itself (frontend/dist).
// API_PROXY overrides the target when :8000 is taken (e.g. API_PROXY=http://127.0.0.1:8010).
const apiTarget = process.env.API_PROXY ?? "http://127.0.0.1:8000";
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { "/api": apiTarget } },
  // `vite preview` serves the production build for the e2e suite (port 4173, same proxy).
  preview: { port: 4173, proxy: { "/api": apiTarget } },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: "./src/test/setup.ts",
    // Only tokens.css is processed (motion.test.ts reads it raw); all other CSS is skipped.
    css: { include: [/tokens\.css/] },
    include: ["src/**/*.test.{ts,tsx}"],
    exclude: ["tests/**", "node_modules/**"],
  },
});
