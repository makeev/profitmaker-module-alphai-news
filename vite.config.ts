import { defineConfig } from 'vite';
import { profitmakerModule } from '@profitmaker/module-sdk/vite';

const { resolve, build } = profitmakerModule({ entry: 'src/frontend/index.ts' });
export default defineConfig({
  resolve,
  build: {
    outDir: build.outDir,
    emptyOutDir: true,
    lib: { ...build.lib, cssFileName: 'style' },
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
