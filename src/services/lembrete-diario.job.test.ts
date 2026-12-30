import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    listar: vi.fn(),
    enviar: vi.fn(),
    addToHistory: vi.fn(),
}));
vi.mock('../repositories/lembrete-agendamento.repository', () => ({
    getLembreteAgendamentoRepository: () => ({
        listarParaLembreteDiario: mocks.listar,
    }),
}));
vi.mock('./lembrete-agendamento.service', () => ({
    enviarLembreteAgendamento: mocks.enviar,
    montarTextoLembrete: () => 'texto do lembrete',
}));
vi.mock('./gemini.service', () => ({ addToHistory: mocks.addToHistory }));

import { validarLembreteDiarioConfig } from '../config/lembrete-diario';
import { AppError } from '../lib/app-error';
import { iniciarJobLembreteDiario } from './lembrete-diario.job';

const MINUTO = 60_000;
const HORA = 60 * MINUTO;
const agendamento = (id: string, telefone = '5511999999999') => ({
    id,
    cliente: { nome: 'Cliente', telefone },
});

describe('job do lembrete diário', () => {
    let parar: (() => void) | undefined;

    /** `horario` em Brasília, no dia 04/01/2027. */
    const iniciarAs = async (horario: string) => {
        vi.setSystemTime(new Date(`2027-01-04T${horario}:00-03:00`));
        parar = iniciarJobLembreteDiario();
        await vi.advanceTimersByTimeAsync(0);
    };

    beforeEach(() => {
        vi.useFakeTimers();
        vi.resetAllMocks();
        vi.spyOn(console, 'info').mockImplementation(() => {});
        vi.spyOn(console, 'error').mockImplementation(() => {});
        mocks.listar.mockResolvedValue([]);
        mocks.enviar.mockResolvedValue({ status: 'ACEITO' });
        vi.stubEnv('WHATSAPP_PROVIDER', 'ycloud');
        vi.stubEnv('LEMBRETE_DIARIO_ENABLED', 'true');
        vi.stubEnv('LEMBRETE_DIARIO_HORA', '');
        vi.stubEnv('LEMBRETE_DIARIO_ALLOWLIST', '');
    });

    afterEach(() => {
        parar?.();
        parar = undefined;
        vi.useRealTimers();
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    it('desligado, não consulta nada', async () => {
        vi.stubEnv('LEMBRETE_DIARIO_ENABLED', 'false');
        await iniciarAs('20:00');
        await vi.advanceTimersByTimeAsync(48 * HORA);
        expect(mocks.listar).not.toHaveBeenCalled();
    });

    it('envia às 21h, uma vez por dia, para o dia seguinte em Brasília', async () => {
        mocks.listar.mockResolvedValue([agendamento('a')]);
        await iniciarAs('20:00');
        await vi.advanceTimersByTimeAsync(HORA - 1);
        expect(mocks.listar).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);
        expect(mocks.listar).toHaveBeenCalledWith(
            new Date('2027-01-05T00:00:00-03:00'),
            new Date('2027-01-06T00:00:00-03:00'),
        );
        expect(mocks.enviar).toHaveBeenCalledWith('a');
        expect(mocks.addToHistory).toHaveBeenCalledWith(
            '5511999999999',
            'model',
            'texto do lembrete',
        );

        await vi.advanceTimersByTimeAsync(24 * HORA - 1);
        expect(mocks.listar).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(mocks.listar).toHaveBeenCalledTimes(2);
        expect(mocks.listar.mock.lastCall![0]).toEqual(
            new Date('2027-01-06T00:00:00-03:00'),
        );
    });

    it.each([
        ['21:59', 1],
        ['22:00', 0],
        ['23:30', 0],
    ])('iniciado às %s, faz %i envio(s) na hora', async (horario, vezes) => {
        await iniciarAs(horario);
        expect(mocks.listar).toHaveBeenCalledTimes(vezes);
    });

    it('iniciado após a janela, volta a enviar no dia seguinte', async () => {
        await iniciarAs('23:00');
        await vi.advanceTimersByTimeAsync(22 * HORA);
        expect(mocks.listar).toHaveBeenCalledTimes(1);
    });

    it('falha de um cliente não impede os demais nem entra no histórico', async () => {
        mocks.listar.mockResolvedValue(['a', 'b', 'c'].map((id) => agendamento(id)));
        mocks.enviar
            .mockRejectedValueOnce(
                new AppError('Falha', 502, { motivo: 'FALHA_ENVIO' }),
            )
            .mockRejectedValueOnce(
                new AppError('Já', 409, { motivo: 'LEMBRETE_JA_ENVIADO' }),
            );
        await iniciarAs('21:00');

        expect(mocks.enviar).toHaveBeenCalledTimes(3);
        expect(mocks.addToHistory).toHaveBeenCalledTimes(1);
        expect(console.info).toHaveBeenCalledWith(
            '[LEMBRETE DIARIO] ciclo_finalizado',
            { candidatos: 3, enviados: 1, pulados: 1, falhas: 1 },
        );
    });

    it('respeita a allowlist', async () => {
        vi.stubEnv('LEMBRETE_DIARIO_ALLOWLIST', '5511888888888');
        mocks.listar.mockResolvedValue([
            agendamento('fora'),
            agendamento('dentro', '5511888888888'),
        ]);
        await iniciarAs('21:00');
        expect(mocks.enviar.mock.calls).toEqual([['dentro']]);
    });

    it('tenta a consulta de novo em 5 min, só até o fim da janela', async () => {
        mocks.listar.mockRejectedValue(new Error('banco fora'));
        await iniciarAs('21:00');
        await vi.advanceTimersByTimeAsync(5 * MINUTO);
        expect(mocks.listar).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(20 * HORA);
        expect(mocks.listar).toHaveBeenCalledTimes(12);
    });

    it('parado no meio do ciclo, não envia o restante', async () => {
        mocks.listar.mockResolvedValue([agendamento('a'), agendamento('b')]);
        mocks.enviar.mockImplementation(async () => parar?.());
        vi.setSystemTime(new Date('2027-01-04T20:59:00-03:00'));
        parar = iniciarJobLembreteDiario();
        await vi.advanceTimersByTimeAsync(25 * HORA);
        expect(mocks.enviar).toHaveBeenCalledTimes(1);
    });

    it.each(['24', '-1', '9.5', 'abc'])('recusa a hora %s', (hora) => {
        vi.stubEnv('LEMBRETE_DIARIO_HORA', hora);
        expect(() => validarLembreteDiarioConfig()).toThrow(
            'LEMBRETE_DIARIO_HORA',
        );
    });
});
