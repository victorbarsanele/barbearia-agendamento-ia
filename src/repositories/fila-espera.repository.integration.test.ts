import { randomUUID } from 'node:crypto';
import {
    PeriodoFilaEspera,
    StatusAgendamento,
    StatusOfertaFilaEspera,
} from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import prisma from '../lib/prisma';
import { FilaEsperaRepository } from './fila-espera.repository';

const INICIO = new Date('2099-01-05T18:00:00.000Z');
const FIM = new Date('2099-01-05T18:30:00.000Z');
const AGORA = new Date('2099-01-04T12:00:00.000Z');
const EXPIRA = new Date('2099-01-04T12:30:00.000Z');

describe('FilaEsperaRepository integração', () => {
    const repository = new FilaEsperaRepository(prisma);
    let servicoId = '';
    let clienteId = '';
    let vagaId = '';
    let telefone = '';

    const novaEntrada = (sufixo = '', data = '2099-01-05') =>
        repository.entrar(
            {
                telefone: `${telefone}${sufixo}`,
                nomeCliente: 'Fila integração',
                servicoId,
                data,
                periodo: PeriodoFilaEspera.TARDE,
            },
            3,
        );
    const entrar = async (sufixo = '', data?: string) => {
        const resultado = await novaEntrada(sufixo, data);
        if (resultado.resultado === 'limite') throw new Error('limite');
        return resultado.entrada;
    };
    const ofertar = (entradaId: string) =>
        repository.criarOferta({
            vagaId,
            entradaId,
            inicio: INICIO,
            fim: FIM,
            expiraEm: EXPIRA,
            agora: AGORA,
        });

    beforeEach(async () => {
        telefone = `fila-${randomUUID()}`;
        const servico = await prisma.servico.create({
            data: { nome: telefone, duracaoMinutos: 30 },
        });
        servicoId = servico.id;
        const cliente = await prisma.cliente.create({
            data: { nome: 'Fila integração', telefone },
        });
        clienteId = cliente.id;
        const vaga = await prisma.vagaFilaEspera.create({
            data: { inicio: INICIO, fim: FIM },
        });
        vagaId = vaga.id;
    });

    afterEach(async () => {
        await prisma.vagaFilaEspera.deleteMany({ where: { id: vagaId } });
        await prisma.agendamento.deleteMany({ where: { clienteId } });
        await prisma.cliente.deleteMany({ where: { id: clienteId } });
        // Entradas e ofertas saem em cascata com o serviço.
        await prisma.servico.deleteMany({ where: { id: servicoId } });
    });

    it('repetir dia e serviço mantém o lugar, mesmo com cliques simultâneos', async () => {
        const resultados = await Promise.all([novaEntrada(), novaEntrada()]);
        expect(resultados.map((r) => r.resultado).sort()).toEqual([
            'atualizada',
            'criada',
        ]);
    });

    it('respeita o limite de entradas ativas', async () => {
        await entrar('', '2099-01-05');
        await entrar('', '2099-01-06');
        await entrar('', '2099-01-07');
        expect(await novaEntrada('', '2099-01-08')).toEqual({
            resultado: 'limite',
        });
    });

    it('guarda e lista a data sem deslocar o dia', async () => {
        const entrada = await entrar();
        const ativas = await repository.listarAtivas('2099-01-05');
        expect(ativas.map((item) => item.id)).toContain(entrada.id);
    });

    it('duas ofertas simultâneas para a mesma vaga: só uma vence', async () => {
        const a = await entrar('a');
        const b = await entrar('b');
        const ofertas = await Promise.all([ofertar(a.id), ofertar(b.id)]);
        expect(ofertas.filter(Boolean)).toHaveLength(1);
        expect(
            (await repository.listarReservas(INICIO, FIM, AGORA)).length,
        ).toBe(1);
        expect(await repository.listarReservas(INICIO, FIM, EXPIRA)).toEqual(
            [],
        );
    });

    it('não oferece horário já agendado', async () => {
        const entrada = await entrar();
        await prisma.agendamento.create({
            data: {
                clienteId,
                servicoId,
                dataHoraInicio: INICIO,
                dataHoraFim: FIM,
                status: StatusAgendamento.AGENDADO,
            },
        });
        expect(await ofertar(entrada.id)).toBeNull();
    });

    it('clique duplo: só uma transição passa', async () => {
        const entrada = await entrar();
        const oferta = await ofertar(entrada.id);
        const aceitar = () =>
            repository.transicionarOferta(
                oferta!.id,
                [StatusOfertaFilaEspera.ABERTA],
                StatusOfertaFilaEspera.CONFIRMANDO,
                { venceDepoisDe: AGORA },
            );
        const resultados = await Promise.all([aceitar(), aceitar()]);
        expect(resultados.filter(Boolean)).toHaveLength(1);
    });

    it('segunda oferta ignorada remove da fila', async () => {
        const entrada = await entrar();
        for (const status of ['ATIVA', 'REMOVIDA']) {
            await ofertar(entrada.id);
            await repository.expirarOfertas(EXPIRA, 2);
            expect(
                await prisma.entradaFilaEspera.findUniqueOrThrow({
                    where: { id: entrada.id },
                    select: { status: true },
                }),
            ).toEqual({ status });
            await prisma.ofertaFilaEspera.deleteMany({
                where: { entradaId: entrada.id },
            });
        }
    });

    it('sair da fila encerra a oferta em aberto e exige o próprio telefone', async () => {
        const entrada = await entrar();
        const oferta = await ofertar(entrada.id);
        expect(
            await repository.encerrarEntrada(entrada.id, 'SAIU', 'outro'),
        ).toBe(false);
        expect(
            await repository.encerrarEntrada(entrada.id, 'SAIU', telefone),
        ).toBe(true);
        expect((await repository.obterOferta(oferta!.id))?.status).toBe(
            StatusOfertaFilaEspera.RECUSADA,
        );
    });
});
