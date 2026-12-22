import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
    return {
      base: mode === 'production' ? '/2026-victimsupport/' : '/',
      server: {
        port: 5174,
        host: '0.0.0.0',
      },
      plugins: [react()],
      test: {
        // `sam build` copies ai-lambda/src into .aws-sam/build/, test files
        // included, so without this vitest runs every Lambda test twice and
        // reports an inflated count.
        exclude: ['**/node_modules/**', '**/dist/**', '**/.aws-sam/**', '**/.history/**'],
      },
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        }
      }
    };
});
