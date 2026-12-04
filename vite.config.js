import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// Static SPA build → deployable to Netlify / GitHub Pages.
export default defineConfig({
  plugins: [svelte()],
  build: { target: 'es2020', outDir: 'dist' },
});
