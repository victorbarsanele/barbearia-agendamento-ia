import type { BloqueioHorario } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { buscarConflitoEmLista } from './bloqueio.repository';

vi.mock('../lib/prisma', () => ({ default: {} }));

describe('bloqueio.repository.buscarConflitoEmLista', () => {
    const bloqueioDeSegunda = {
        id: 'bloqueio-1',
        recorrencia: 'SEMANAL',
        escopo: 'TOTAL',
        diaSemana: 1,
        horaInicioMinutos: 17 * 60,
        horaFimMinutos: 18 * 60,
        dataHoraInicio: null,
        dataHoraFim: null,
    } as unknown as BloqueioHorario;

    it.each([
        ['segunda', '2027-01-04', bloqueioDeSegunda],
        ['terça', '2027-01-05', null],
    ])('aplica bloqueio semanal de segunda na %s', (_dia, data, esperado) => {
        expect(
            buscarConflitoEmLista(
                [bloqueioDeSegunda],
                new Date(`${data}T17:00:00-03:00`),
                new Date(`${data}T17:30:00-03:00`),
            ),
        ).toBe(esperado);
    });
});
