import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ processar: vi.fn(), registrarVaga: vi.fn() }));
vi.mock('./fila-espera.service', () => ({
    processarFilaEspera: mocks.processar,
}));
vi.mock('../repositories/fila-espera.repository', () => ({
    getFilaEsperaRepository: () => ({ registrarVaga: mocks.registrarVaga }),
}));

import { notificarFilaEspera } from '../lib/fila-espera-events';
import { iniciarJobFilaEspera } from './fila-espera.job';

const AGORA = new Date('2027-01-04T13:00:00.000Z');
const vaga = {
    tipo: 'vaga-aberta' as const,
    inicio: new Date('2027-01-05T13:00:00.000Z'),
    fim: new Date('2027-01-05T13:30:00.000Z'),
};

describe('job da fila de espera', () => {
    let parar: (() => void) | undefined;

    beforeEach(() => {
        vi.useFakeTimers({ now: AGORA });
        vi.clearAllMocks();
        vi.spyOn(console, 'error').mockImplementation(() => {});
        mocks.processar.mockResolvedValue(null);
        mocks.registrarVaga.mockResolvedValue(undefined);
        vi.stubEnv('FILA_ESPERA_ENABLED', 'true');
    });

    afterEach(() => {
        parar?.();
        vi.useRealTimers();
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    it('desligado, não consulta nem reage a eventos', async () => {
        vi.stubEnv('FILA_ESPERA_ENABLED', 'false');
        parar = iniciarJobFilaEspera();
        notificarFilaEspera(vaga);
        await vi.advanceTimersByTimeAsync(24 * 3_600_000);
        expect(mocks.processar).not.toHaveBeenCalled();
        expect(mocks.registrarVaga).not.toHaveBeenCalled();
    });

    it('grava a vaga antes de avaliar e ignora vaga passada', async () => {
        parar = iniciarJobFilaEspera();
        await vi.advanceTimersByTimeAsync(0);
        mocks.processar.mockClear();
        notificarFilaEspera({ ...vaga, inicio: new Date(0), fim: new Date(1) });
        await vi.advanceTimersByTimeAsync(0);
        expect(mocks.registrarVaga).not.toHaveBeenCalled();
        notificarFilaEspera(vaga);
        await vi.advanceTimersByTimeAsync(0);
        expect(mocks.registrarVaga).toHaveBeenCalledWith(vaga.inicio, vaga.fim);
        expect(mocks.processar).toHaveBeenCalledTimes(1);
    });

    it('acorda no prazo devolvido pelo motor', async () => {
        mocks.processar.mockResolvedValueOnce(
            new Date(AGORA.getTime() + 600_000),
        );
        parar = iniciarJobFilaEspera();
        await vi.advanceTimersByTimeAsync(599_000);
        expect(mocks.processar).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(mocks.processar).toHaveBeenCalledTimes(2);
    });

    it('evento durante um ciclo provoca outro ciclo', async () => {
        let liberar!: (valor: null) => void;
        mocks.processar.mockImplementationOnce(
            () => new Promise((resolve) => (liberar = resolve)),
        );
        parar = iniciarJobFilaEspera();
        notificarFilaEspera({ tipo: 'avaliar' });
        expect(mocks.processar).toHaveBeenCalledTimes(1);
        liberar(null);
        await vi.advanceTimersByTimeAsync(0);
        expect(mocks.processar).toHaveBeenCalledTimes(2);
    });

    it('falha no ciclo tenta de novo em 5 min', async () => {
        mocks.processar.mockRejectedValueOnce(new Error('banco'));
        parar = iniciarJobFilaEspera();
        await vi.advanceTimersByTimeAsync(300_000);
        expect(mocks.processar).toHaveBeenCalledTimes(2);
    });
});
