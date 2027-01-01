import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // VS Code integration tests need the extension host and are run by
    // `npm run test:integration`, not by the ordinary unit-test command.
    exclude: ['test/integration/**', 'out/**', '**/node_modules/**']
  }
});
