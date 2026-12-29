import { StatusAgendamento } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../lib/prisma', () => ({ default: {} }));

import { calcularDiasLotadosPuro } from './gemini.service';

const br = (texto: string) => new Date(`${texto}:00-03:00`);
// Seg a sex, 9h às 12h. 04/01/2027 é segunda.
const configuracao = [1, 2, 3, 4, 5].map((diaSemana) => ({
    diaSemana,
    horaAberturaMinutos: 9 * 60,
    horaFechamentoMinutos: 12 * 60,
    almocoInicioMinutos: null,
    almocoFimMinutos: null,
    limiteExtensaoMinutos: null,
    ultimoInicioExtensaoMinutos: null,
}));
const servico = { duracaoMinutos: 30, permiteExtensaoFechamento: false };
const ocupado = (data: string, das = '09:00', ate = '12:00') => ({
    id: data,
    status: StatusAgendamento.AGENDADO,
    dataHoraInicio: br(`${data}T${das}`),
    dataHoraFim: br(`${data}T${ate}`),
});
const bloqueio = (data: string) => ({
    id: 'b',
    motivo: 'Folga',
    escopo: 'TODOS',
    recorrencia: 'PONTUAL',
    dataHoraInicio: br(`${data}T00:00`),
    dataHoraFim: br(`${data}T23:59`),
    diaSemana: null,
    horaInicioMinutos: null,
    horaFimMinutos: null,
    createdAt: new Date(0),
});

function lotados(
    agendamentos: unknown[],
    bloqueios: unknown[] = [],
    agora = br('2027-01-04T07:00'),
    fim = '2027-01-10',
) {
    return calcularDiasLotadosPuro(
        '2027-01-04',
        fim,
        configuracao as never,
        servico as never,
        {
            agendamentos,
            bloqueios,
            agora,
            configuracaoAntecedencia: {
                minAntecedenciaMinutos: 60,
                ofertaFolgaMinutos: 0,
            },
        } as never,
    );
}

describe('dias lotados', () => {
    it('só conta o dia cheio de agendamentos, com os períodos possíveis', () => {
        expect(
            lotados([ocupado('2027-01-05'), ocupado('2027-01-06', '09:00', '11:30')]),
        ).toEqual([{ data: '2027-01-05', periodos: ['m'] }]);
    });

    it('folga e bloqueio não são lotação', () => {
        // 09 e 10/01 são fim de semana, sem expediente.
        expect(lotados([], [bloqueio('2027-01-05')])).toEqual([]);
        expect(
            lotados([ocupado('2027-01-05')], [bloqueio('2027-01-05')]),
        ).toEqual([]);
    });

    it('hoje sem antecedência não é lotação', () => {
        expect(
            lotados(
                [ocupado('2027-01-04')],
                [],
                br('2027-01-04T11:15'),
                '2027-01-04',
            ),
        ).toEqual([]);
    });
});
