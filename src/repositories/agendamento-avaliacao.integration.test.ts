import { StatusAgendamento } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import prisma from '../lib/prisma';
import { reservarAvaliacaoDoDia } from './agendamento.repository';

let clienteId: string;
let servicoId: string;

async function criarAgendamento(
    inicioIso: string,
    status: StatusAgendamento = StatusAgendamento.AGENDADO,
) {
    const dataHoraInicio = new Date(inicioIso);
    return prisma.agendamento.create({
        data: {
            clienteId,
            servicoId,
            dataHoraInicio,
            dataHoraFim: new Date(dataHoraInicio.getTime() + 30 * 60_000),
            status,
        },
    });
}

beforeEach(async () => {
    const sufixo = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const cliente = await prisma.cliente.create({
        data: {
            nome: `Cliente Avaliacao ${sufixo}`,
            telefone: `55119${sufixo.slice(-8)}`,
        },
    });
    const servico = await prisma.servico.create({
        data: {
            nome: `Servico Avaliacao ${sufixo}`,
            duracaoMinutos: 30,
            preco: null,
            permiteExtensaoFechamento: false,
        },
    });
    clienteId = cliente.id;
    servicoId = servico.id;
});

afterEach(async () => {
    await prisma.agendamento.deleteMany({ where: { clienteId } });
    await prisma.servico.delete({ where: { id: servicoId } });
    await prisma.cliente.delete({ where: { id: clienteId } });
});

describe('reservarAvaliacaoDoDia (integração)', () => {
    const agora = new Date('2030-03-15T15:00:00.000Z');

    it('reserva uma vez e depois retorna JA_SOLICITADO', async () => {
        const ag = await criarAgendamento('2030-03-15T13:00:00.000Z');

        const primeira = await reservarAvaliacaoDoDia(clienteId, agora);
        const segunda = await reservarAvaliacaoDoDia(clienteId, agora);

        expect(primeira).toEqual({ resultado: 'RESERVADO', ids: [ag.id] });
        expect(segunda).toEqual({ resultado: 'JA_SOLICITADO' });
        const salvo = await prisma.agendamento.findUniqueOrThrow({
            where: { id: ag.id },
        });
        expect(salvo.avaliacaoSolicitadaEm?.toISOString()).toBe(
            agora.toISOString(),
        );
    });

    it('chamadas concorrentes reservam no máximo uma vez', async () => {
        await criarAgendamento('2030-03-15T13:00:00.000Z');

        const resultados = await Promise.all(
            Array.from({ length: 8 }, () =>
                reservarAvaliacaoDoDia(clienteId, agora),
            ),
        );

        expect(
            resultados.filter((item) => item.resultado === 'RESERVADO'),
        ).toHaveLength(1);
        expect(
            resultados
                .filter((item) => item.resultado !== 'RESERVADO')
                .every(
                    (item) =>
                        item.resultado === 'JA_SOLICITADO' ||
                        item.resultado === 'CONCORRENCIA',
                ),
        ).toBe(true);
    });

    it('considera elegível o agendamento iniciado exatamente agora', async () => {
        const ag = await criarAgendamento(agora.toISOString());

        await expect(reservarAvaliacaoDoDia(clienteId, agora)).resolves.toEqual(
            { resultado: 'RESERVADO', ids: [ag.id] },
        );
    });

    it('ignora agendamento futuro, cancelado e de outro dia local', async () => {
        await criarAgendamento('2030-03-15T15:00:00.001Z');
        await criarAgendamento(
            '2030-03-15T12:00:00.000Z',
            StatusAgendamento.CANCELADO,
        );
        // 02:59Z do dia 16 ainda é dia 15 em Brasília; 03:00Z de 15 é início do dia 15.
        await criarAgendamento('2030-03-14T14:00:00.000Z');

        await expect(reservarAvaliacaoDoDia(clienteId, agora)).resolves.toEqual(
            { resultado: 'SEM_ELEGIVEL' },
        );
    });

    it('respeita a virada do dia em Brasília', async () => {
        const ag = await criarAgendamento('2030-03-16T02:30:00.000Z');
        const depoisDaMeiaNoite = new Date('2030-03-16T03:00:00.000Z');
        const antesDaMeiaNoite = new Date('2030-03-16T02:59:59.999Z');

        await expect(
            reservarAvaliacaoDoDia(clienteId, depoisDaMeiaNoite),
        ).resolves.toEqual({ resultado: 'SEM_ELEGIVEL' });
        await expect(
            reservarAvaliacaoDoDia(clienteId, antesDaMeiaNoite),
        ).resolves.toEqual({ resultado: 'RESERVADO', ids: [ag.id] });
    });

    it('não reserva para outro cliente', async () => {
        await criarAgendamento('2030-03-15T13:00:00.000Z');

        await expect(
            reservarAvaliacaoDoDia(
                '00000000-0000-0000-0000-000000000000',
                agora,
            ),
        ).resolves.toEqual({ resultado: 'SEM_ELEGIVEL' });
    });
});
