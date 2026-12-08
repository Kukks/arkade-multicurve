import { defineConfig } from "vite";

export default defineConfig({
    base: "/arkade-multicurve/",
    build: { target: "esnext" },
    // Pre-bundling rewrites the compiler's `new URL(…wasm, import.meta.url)` and loses the WASM.
    optimizeDeps: { exclude: ["@arkade-os/compiler"] },
});
