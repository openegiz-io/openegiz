import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: './',
  // React 19 supplies the memo-cache helper consumed by React Flow.
  resolve: { alias: { 'react-compiler-runtime': 'react/compiler-runtime' } },
  server: { fs: { allow: ['.', '../docs/img'] } },
  build: { target: 'es2022' },
});
