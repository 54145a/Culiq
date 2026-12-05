import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const here = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
	build: {
		// The frame runs in a bare sandboxed page — Vite's modulepreload polyfill
		// references document on load, which nothing here guarantees.
		modulePreload: { polyfill: false },
		// OutDir is the repo root because CRXJS resolves the manifest's
		// sandbox.pages entry against it; the JS chunk is written one level
		// deeper, into public/, so the extension build ships it.
		outDir: resolve(here, "../.."),
		emptyOutDir: false,
		rollupOptions: {
			input: resolve(here, "sandbox-frame.html"),
			// A stable name: the manifest's sandbox.pages entry and the frame
			// smoke both reference public/sandbox-frame.js by path.
			output: { entryFileNames: "public/sandbox-frame.js" },
		},
	},
});
