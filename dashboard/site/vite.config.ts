import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const root = fileURLToPath(new URL(".", import.meta.url));

/**
 * The landing page and its docs page (`bun run site:dev`, `bun run site:build`): a static site, apart from
 * the dashboard. Two HTML entries and no router: `/` and `/docs/`.
 */
export default defineConfig({
  root,
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": `${root}src` } },
  build: {
    outDir: `${root}dist`,
    emptyOutDir: true,
    rollupOptions: { input: { index: `${root}index.html`, docs: `${root}docs/index.html` } },
  },
});
