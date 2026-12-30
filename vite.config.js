import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Vercel supplies the production domain even when building a preview.
  define: {
    'import.meta.env.PRODUCTION_HOST': JSON.stringify(process.env.VERCEL_PROJECT_PRODUCTION_URL || '')
  },
  server: { port: 5173 }
});
