import { writeFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// SOLAR_SITE=https://solar.example npm run dev  shows that site's readings instead of the demo's.
const site = process.env.SOLAR_SITE;

export default defineConfig({
  base: "./",
  plugins: [
    react(),
    {
      // The built files as one ConfigMap, for a Kubernetes cluster to pull. Its keys cannot hold a "/", so everything is in one folder.
      name: "kustomization",
      apply: "build",
      writeBundle(options, bundle) {
        const files = [...Object.keys(bundle), "config.json"].sort().map(f => `      - ${f}\n`).join("");
        writeFileSync(`${options.dir}/kustomization.yaml`, `apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
configMapGenerator:
  - name: solar-page
    files:
${files}generatorOptions:
  disableNameSuffixHash: true
`);
      },
    },
  ],
  build: { assetsDir: "", assetsInlineLimit: 0 },
  server: site ? { proxy: Object.fromEntries(["/api", "/config.json"].map(p => [p, { target: site, changeOrigin: true }])) } : {},
});
