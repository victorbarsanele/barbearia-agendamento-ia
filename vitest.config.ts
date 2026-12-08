import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        environment: 'node',
        include: ['src/**/*.test.ts'],
        // Testes de integração compartilham o mesmo banco; paralelismo altera baselines de contagem.
        fileParallelism: false,
        coverage: {
            provider: 'v8',
        },
    },
});
