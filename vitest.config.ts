import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		include: ['tests/**/*.test.ts'],
		environment: 'node',
		setupFiles: ['tests/setup.ts'],
		testTimeout: 20_000,
		// Each file builds its own bus, folders, and fake Herdr; files run in their own workers.
		pool: 'forks'
	}
});
