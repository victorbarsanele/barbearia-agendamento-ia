import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    finishConfirmationTiming,
    measureConfirmationPhase,
    startConfirmationTiming,
} from './confirmation-timing';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

describe('confirmation timing', () => {
    it('logs only a fixed phase and duration when enabled', async () => {
        vi.stubEnv('CONFIRMATION_TIMING_ENABLED', 'true');
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});
        const startedAt = startConfirmationTiming();

        await expect(
            measureConfirmationPhase(
                'validacao_disponibilidade',
                async () => 'ok',
            ),
        ).resolves.toBe('ok');
        finishConfirmationTiming('total', startedAt);

        expect(info).toHaveBeenNthCalledWith(
            1,
            'confirmation_timing',
            expect.objectContaining({
                phase: 'validacao_disponibilidade',
                durationMs: expect.any(Number),
            }),
        );
        expect(info).toHaveBeenNthCalledWith(
            2,
            'confirmation_timing',
            expect.objectContaining({
                phase: 'total',
                durationMs: expect.any(Number),
            }),
        );
        expect(info.mock.calls).toHaveLength(2);
    });

    it('does not log when disabled by default', async () => {
        vi.stubEnv('CONFIRMATION_TIMING_ENABLED', 'false');
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});

        await measureConfirmationPhase('envio_ycloud', async () => undefined);
        finishConfirmationTiming('total', startConfirmationTiming());

        expect(info).not.toHaveBeenCalled();
    });

    it('logs the deterministic slot-to-summary phase when enabled', async () => {
        vi.stubEnv('CONFIRMATION_TIMING_ENABLED', 'true');
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});

        await measureConfirmationPhase('hor_ate_resumo', async () => 'ok');

        expect(info).toHaveBeenCalledWith(
            'confirmation_timing',
            expect.objectContaining({
                phase: 'hor_ate_resumo',
                durationMs: expect.any(Number),
            }),
        );
    });
});
