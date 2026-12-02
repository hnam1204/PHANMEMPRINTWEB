import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: { target: ["chrome87", "edge88", "firefox78", "safari14", "ios14"] },
  server: {
    proxy: {
      "/api": "http://127.0.0.1:8787",
    },
  },
});
