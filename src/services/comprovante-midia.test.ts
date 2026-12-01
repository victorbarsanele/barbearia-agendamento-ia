import { describe, expect, it } from 'vitest';
import {
    avaliarElegibilidadeAvaliacao,
    ehComprovanteConfiavel,
    validarClassificacaoComprovante,
} from './comprovante-midia';
import { intervaloDoDiaEmBrasilia } from '../utils/dia-semana';

const agora = new Date('2026-11-30T15:00:00.000Z');

function candidato(
    id: string,
    dataHoraInicio: string,
    extra: Partial<{ status: string; avaliacaoSolicitadaEm: Date | null }> = {},
) {
    return {
        id,
        dataHoraInicio: new Date(dataHoraInicio),
        status: 'AGENDADO',
        avaliacaoSolicitadaEm: null,
        ...extra,
    };
}

describe('validarClassificacaoComprovante', () => {
    it('aceita tipo e confiança válidos, incluindo os extremos', () => {
        expect(
            validarClassificacaoComprovante({ tipo: 'outro', confianca: 0 }),
        ).toEqual({ ok: true, tipo: 'outro', confianca: 0 });
        expect(
            validarClassificacaoComprovante({
                tipo: 'referencia_corte',
                confianca: 1,
            }),
        ).toEqual({ ok: true, tipo: 'referencia_corte', confianca: 1 });
    });

    it.each([
        undefined,
        null,
        'x',
        {},
        { tipo: 'comprovante_pix' },
        { tipo: 'desconhecido', confianca: 0.9 },
        { tipo: 'outro', confianca: -0.1 },
        { tipo: 'outro', confianca: 1.01 },
        { tipo: 'outro', confianca: Number.NaN },
        { tipo: 'outro', confianca: '0.9' },
    ])('rejeita %j', (value) => {
        expect(validarClassificacaoComprovante(value)).toEqual({ ok: false });
    });
});

describe('ehComprovanteConfiavel', () => {
    it('exige comprovante_pix com confiança >= 0.85', () => {
        expect(
            ehComprovanteConfiavel({
                ok: true,
                tipo: 'comprovante_pix',
                confianca: 0.85,
            }),
        ).toBe(true);
        expect(
            ehComprovanteConfiavel({
                ok: true,
                tipo: 'comprovante_pix',
                confianca: 0.8499,
            }),
        ).toBe(false);
        expect(
            ehComprovanteConfiavel({
                ok: true,
                tipo: 'referencia_corte',
                confianca: 1,
            }),
        ).toBe(false);
        expect(ehComprovanteConfiavel({ ok: false })).toBe(false);
    });
});

describe('avaliarElegibilidadeAvaliacao', () => {
    it('considera elegível agendamento iniciado exatamente agora', () => {
        expect(
            avaliarElegibilidadeAvaliacao(
                [candidato('a', agora.toISOString())],
                agora,
            ),
        ).toEqual({ resultado: 'ELEGIVEL', ids: ['a'] });
    });

    it('ignora agendamento futuro no mesmo dia', () => {
        expect(
            avaliarElegibilidadeAvaliacao(
                [candidato('a', '2026-11-30T15:00:00.001Z')],
                agora,
            ),
        ).toEqual({ resultado: 'SEM_ELEGIVEL' });
    });

    it('ignora cancelado e lista vazia', () => {
        expect(
            avaliarElegibilidadeAvaliacao(
                [
                    candidato('a', '2026-11-30T13:00:00.000Z', {
                        status: 'CANCELADO',
                    }),
                ],
                agora,
            ),
        ).toEqual({ resultado: 'SEM_ELEGIVEL' });
        expect(avaliarElegibilidadeAvaliacao([], agora)).toEqual({
            resultado: 'SEM_ELEGIVEL',
        });
    });

    it('retorna JA_SOLICITADO se algum elegível já tem marca', () => {
        expect(
            avaliarElegibilidadeAvaliacao(
                [
                    candidato('a', '2026-11-30T12:00:00.000Z', {
                        avaliacaoSolicitadaEm: agora,
                    }),
                    candidato('b', '2026-11-30T13:00:00.000Z'),
                ],
                agora,
            ),
        ).toEqual({ resultado: 'JA_SOLICITADO' });
    });

    it('reserva todos os elegíveis do dia quando há vários', () => {
        expect(
            avaliarElegibilidadeAvaliacao(
                [
                    candidato('a', '2026-11-30T12:00:00.000Z'),
                    candidato('b', '2026-11-30T14:00:00.000Z'),
                ],
                agora,
            ),
        ).toEqual({ resultado: 'ELEGIVEL', ids: ['a', 'b'] });
    });
});

describe('intervaloDoDiaEmBrasilia', () => {
    it('vira o dia às 00:00 de Brasília (UTC-3)', () => {
        const antes = intervaloDoDiaEmBrasilia(
            new Date('2026-12-01T02:59:59.999Z'),
        );
        expect(antes.inicio.toISOString()).toBe('2026-11-30T03:00:00.000Z');
        expect(antes.fimExclusivo.toISOString()).toBe(
            '2026-12-01T03:00:00.000Z',
        );

        const exato = intervaloDoDiaEmBrasilia(
            new Date('2026-12-01T03:00:00.000Z'),
        );
        expect(exato.inicio.toISOString()).toBe('2026-12-01T03:00:00.000Z');
        expect(exato.fimExclusivo.toISOString()).toBe(
            '2026-12-02T03:00:00.000Z',
        );
    });

    it('cobre a virada de ano', () => {
        const intervalo = intervaloDoDiaEmBrasilia(
            new Date('2026-12-31T20:00:00.000Z'),
        );
        expect(intervalo.inicio.toISOString()).toBe('2026-12-31T03:00:00.000Z');
        expect(intervalo.fimExclusivo.toISOString()).toBe(
            '2027-01-01T03:00:00.000Z',
        );
    });
});
