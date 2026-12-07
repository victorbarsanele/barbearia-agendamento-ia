export const CONFIRMATION_TIMING_PHASES = [
    'pre_atalho_total',
    'atalho_ate_confirmado',
    'validacao_disponibilidade',
    'criacao_transacao',
    'pre_check_pacote',
    'lock_dia',
    'sobreposicao',
    'insert',
    'outbox',
    'envio_ycloud',
    'hor_ate_resumo',
    'total',
] as const;

export type ConfirmationTimingPhase =
    (typeof CONFIRMATION_TIMING_PHASES)[number];

export function startConfirmationTiming(): number | undefined {
    return process.env.CONFIRMATION_TIMING_ENABLED === 'true'
        ? performance.now()
        : undefined;
}

export function finishConfirmationTiming(
    phase: ConfirmationTimingPhase,
    startedAt: number | undefined,
): void {
    if (startedAt === undefined) {
        return;
    }

    console.info('confirmation_timing', {
        phase,
        durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
    });
}

export async function measureConfirmationPhase<T>(
    phase: ConfirmationTimingPhase,
    operation: () => Promise<T>,
): Promise<T> {
    const startedAt = startConfirmationTiming();
    try {
        return await operation();
    } finally {
        finishConfirmationTiming(phase, startedAt);
    }
}
