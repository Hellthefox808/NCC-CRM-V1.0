// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - TanStack devtools (dev-only, first), tanstackStart, viteReact, tailwindcss, tsConfigPaths,
//     nitro (build-only using cloudflare as a default target), VITE_* env injection, @ path alias,
//     React/TanStack dedupe, error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";
import path from "path";

const rootDir =
  typeof import.meta !== "undefined" && import.meta.dirname ? import.meta.dirname : process.cwd();

export default defineConfig({
  nitro: {
    // On Vercel the preset must be "vercel" so Nitro emits .vercel/output;
    // pin it from the platform env so a dashboard build-command override
    // cannot silently produce an undeployable node-server bundle.
    preset: process.env.VERCEL ? "vercel" : process.env.NITRO_PRESET || "node-server",
  },
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },
  },
  vite: {
    ssr: {
      noExternal: ["lucide-react"],
    },
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: "vendor-react",
                test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              },
              {
                name: "vendor-tanstack",
                test: /[\\/]node_modules[\\/]@tanstack[\\/]/,
              },
              {
                name: "vendor-motion",
                test: /[\\/]node_modules[\\/](framer-motion|motion|motion-dom|motion-utils)[\\/]/,
              },
              {
                name: "vendor-charts",
                test: /[\\/]node_modules[\\/](recharts|d3-.*)[\\/]/,
              },
              {
                name: "vendor-radix",
                test: /[\\/]node_modules[\\/]@radix-ui[\\/]/,
              },
              {
                name: "vendor-icons",
                test: /[\\/]node_modules[\\/]lucide-react[\\/]/,
              },
              {
                name: "vendor-forms",
                test: /[\\/]node_modules[\\/](zod|react-hook-form|input-otp|react-day-picker|date-fns|sonner|canvas-confetti|vaul)[\\/]/,
              },
            ],
          },
        },
      },
    },
    resolve: {
      alias: {
        "@frontend": path.resolve(rootDir, "./frontend"),
        "@backend": path.resolve(rootDir, "./backend"),
        "@agent": path.resolve(rootDir, "./agent"),
        "@components": path.resolve(rootDir, "./frontend/components"),
        "@features": path.resolve(rootDir, "./frontend/features"),
        "@hooks": path.resolve(rootDir, "./frontend/hooks"),
        "@lib": path.resolve(rootDir, "./backend/lib"),
        "@services": path.resolve(rootDir, "./backend/services"),
        "@integrations": path.resolve(rootDir, "./backend/integrations"),
        "@/components": path.resolve(rootDir, "./frontend/components"),
        "@/features": path.resolve(rootDir, "./frontend/features"),
        "@/hooks": path.resolve(rootDir, "./frontend/hooks"),
        "@/lib": path.resolve(rootDir, "./backend/lib"),
        "@/services": path.resolve(rootDir, "./backend/services"),
        "@/integrations": path.resolve(rootDir, "./backend/integrations"),
      },
    },
  },
});
