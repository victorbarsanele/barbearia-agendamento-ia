import {
    OrigemConclusaoAgendamento,
    OrigemAgendamento,
    StatusAgendamento,
    StatusPacoteCliente,
} from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import prisma from '../lib/prisma';
import {
    atualizarUsosAnteriores,
    atualizarComPacoteDoCatalogoNaTransacao,
    atualizarComNumeroNoPacote,
    atualizarPacoteClienteId,
    bloquearDiasAgendaNaTransacao,
    concluirComPacote,
    criarLoteComNumerosNoPacoteNaTransacao,
    criarNaTransacao,
    estornarConclusaoAutomatica,
    isViolacaoDeSobreposicao,
    listarPendentesParaAgendamentoAutoConclusao,
    listarParaConclusaoAutomatica,
    listarAgendamentosAtivosNaJanela,
    listarComFiltros,
    listarOcupacaoNosIntervalos,
    listarSiblingsEditaveisDoLote,
    listarTodos,
    prepararEncaixeDaAtualizacaoNaTransacao,
    reservarNumeroNoPacoteOportunistaNaTransacao,
    trocarNumeroNoPacote,
    validarSobreposicaoNaTransacao,
} from './agendamento.repository';

vi.mock('../lib/prisma', () => ({
    default: {
        $transaction: vi.fn(),
        agendamento: { findMany: vi.fn() },
    },
}));

vi.mock('./pacote.repository', () => ({
    bloquearParaCriacaoNaTransacao: vi.fn(),
}));

vi.mock('./cliente.repository', () => ({
    bloquearParaCriacaoDePacote: vi.fn(),
}));

import * as pacoteRepository from './pacote.repository';
import * as clienteRepository from './cliente.repository';

describe('agendamento.repository.listarTodos', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('ordena por início, encaixe, criação e id', async () => {
        vi.mocked(prisma.agendamento.findMany).mockResolvedValue([] as never);

        await listarTodos();

        expect(prisma.agendamento.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                orderBy: [
                    { dataHoraInicio: 'asc' },
                    { encaixe: 'asc' },
                    { createdAt: 'asc' },
                    { id: 'asc' },
                ],
            }),
        );
    });
});

describe('agendamento.repository.listarAgendamentosAtivosNaJanela', () => {
    it('filtra por sobreposição, exclui cancelados e seleciona só os campos de disponibilidade', async () => {
        vi.clearAllMocks();
        const inicio = new Date('2026-12-02T03:00:00.000Z');
        const fim = new Date('2026-12-12T03:00:00.000Z');
        vi.mocked(prisma.agendamento.findMany).mockResolvedValue([]);

        await listarAgendamentosAtivosNaJanela(inicio, fim);

        expect(prisma.agendamento.findMany).toHaveBeenCalledWith({
            where: {
                status: { not: StatusAgendamento.CANCELADO },
                dataHoraInicio: { lt: fim },
                dataHoraFim: { gt: inicio },
            },
            select: {
                id: true,
                status: true,
                dataHoraInicio: true,
                dataHoraFim: true,
            },
            orderBy: { dataHoraInicio: 'asc' },
        });
    });
});

type PrismaTransactionMock = {
    $queryRaw: ReturnType<typeof vi.fn>;
    $executeRaw: ReturnType<typeof vi.fn>;
    pacoteClienteServico: {
        updateMany: ReturnType<typeof vi.fn>;
        findUnique: ReturnType<typeof vi.fn>;
        findMany: ReturnType<typeof vi.fn>;
        update: ReturnType<typeof vi.fn>;
        createMany: ReturnType<typeof vi.fn>;
        count: ReturnType<typeof vi.fn>;
    };
    pacoteCliente: {
        findUnique: ReturnType<typeof vi.fn>;
        findFirst: ReturnType<typeof vi.fn>;
        createMany: ReturnType<typeof vi.fn>;
        update: ReturnType<typeof vi.fn>;
        updateMany: ReturnType<typeof vi.fn>;
        findUniqueOrThrow: ReturnType<typeof vi.fn>;
    };
    agendamento: {
        count: ReturnType<typeof vi.fn>;
        findMany: ReturnType<typeof vi.fn>;
        update: ReturnType<typeof vi.fn>;
        updateMany: ReturnType<typeof vi.fn>;
        findUnique: ReturnType<typeof vi.fn>;
        findUniqueOrThrow: ReturnType<typeof vi.fn>;
    };
};

const transaction = prisma.$transaction as unknown as ReturnType<typeof vi.fn>;

function configurarTransacao(saldoExistente: { id: string } | null) {
    const tx: PrismaTransactionMock = {
        $queryRaw: vi.fn(),
        $executeRaw: vi.fn(),
        pacoteClienteServico: {
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
            findUnique: vi.fn().mockResolvedValue(saldoExistente),
            findMany: vi
                .fn()
                .mockResolvedValue([
                    { servicoId: 'servico-1', quantidadeTotal: 4 },
                ]),
            update: vi.fn().mockResolvedValue({}),
            createMany: vi.fn().mockResolvedValue({ count: 1 }),
            count: vi.fn().mockResolvedValue(1),
        },
        pacoteCliente: {
            findUnique: vi.fn().mockResolvedValue({
                clienteId: 'cliente-1',
                pacoteId: 'pacote-1',
            }),
            findFirst: vi.fn().mockResolvedValue(null),
            createMany: vi.fn().mockResolvedValue({ count: 1 }),
            findUniqueOrThrow: vi
                .fn()
                .mockResolvedValue({ id: 'pacote-cliente-1', status: 'ATIVO' }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            update: vi.fn().mockResolvedValue({
                id: 'pacote-cliente-1',
                status: 'ATIVO',
            }),
        },
        agendamento: {
            count: vi.fn().mockResolvedValue(0),
            findMany: vi.fn().mockResolvedValue([]),
            update: vi.fn().mockResolvedValue({ id: 'agendamento-1' }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            findUnique: vi
                .fn()
                .mockResolvedValue({ status: StatusAgendamento.AGENDADO }),
            findUniqueOrThrow: vi
                .fn()
                .mockResolvedValue({ id: 'agendamento-1' }),
        },
    };
    tx.$queryRaw.mockResolvedValue([
        { id: 'saldo-1', quantidadeRestante: saldoExistente ? 0 : 1 },
    ]);

    transaction.mockImplementation(async (callback) => callback(tx));
    return tx;
}

function configurarEstorno(
    tx: PrismaTransactionMock,
    renovacao: { id: string; status: StatusPacoteCliente } | null,
    saldosRenovacao: {
        quantidadeTotal: number;
        quantidadeRestante: number;
    }[] = [],
    agendamentosRenovacao = 0,
    clienteIdAgendamento = 'cliente-1',
) {
    tx.agendamento.findUnique.mockResolvedValueOnce({
        clienteId: 'cliente-1',
    });
    tx.pacoteCliente.findUnique.mockReset();
    tx.pacoteCliente.findUnique.mockResolvedValueOnce(renovacao);
    tx.$queryRaw
        .mockReset()
        .mockResolvedValueOnce([{ id: 'cliente-1' }])
        .mockResolvedValueOnce([
            {
                clienteId: clienteIdAgendamento,
                pacoteClienteId: 'pacote-cliente-1',
                servicoId: 'servico-1',
                status: StatusAgendamento.AGENDADO,
                concluido: true,
                concluidoEm: new Date('2026-07-20T11:00:00Z'),
                concluidoPor: OrigemConclusaoAgendamento.AUTOMATICO,
            },
        ]);

    if (renovacao?.status === StatusPacoteCliente.ATIVO) {
        tx.$queryRaw.mockResolvedValueOnce(saldosRenovacao);
        tx.agendamento.count.mockResolvedValueOnce(agendamentosRenovacao);
        tx.pacoteCliente.findUnique.mockResolvedValueOnce({
            status: renovacao.status,
        });
    }

    if (renovacao?.status !== StatusPacoteCliente.FINALIZADO) {
        tx.$queryRaw.mockResolvedValueOnce([
            {
                id: 'saldo-1',
                quantidadeTotal: 4,
                usosAnteriores: 0,
                quantidadeRestante: 0,
            },
        ]);
    }
}

describe('agendamento.repository.concluirComPacote', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('retorna 404 quando PacoteClienteServico não existe para pacoteClienteId e servicoId', async () => {
        const tx = configurarTransacao(null);
        tx.$queryRaw.mockResolvedValueOnce([]);

        await expect(
            concluirComPacote(
                'agendamento-1',
                'pacote-cliente-1',
                'servico-1',
                OrigemConclusaoAgendamento.MANUAL,
                new Date('2026-07-20T12:00:00Z'),
            ),
        ).rejects.toMatchObject({
            name: 'AppError',
            message: 'Pacote do cliente não encontrado.',
            statusCode: 404,
        });

        expect(tx.agendamento.updateMany).toHaveBeenCalledTimes(1);
        expect(tx.pacoteClienteServico.update).not.toHaveBeenCalled();
    });

    it('retorna 400 quando PacoteClienteServico existe com quantidadeRestante zerada', async () => {
        const tx = configurarTransacao({ id: 'pacote-cliente-servico-1' });
        tx.$queryRaw.mockResolvedValueOnce([
            { id: 'saldo-1', quantidadeRestante: 0 },
        ]);

        await expect(
            concluirComPacote(
                'agendamento-1',
                'pacote-cliente-1',
                'servico-1',
                OrigemConclusaoAgendamento.MANUAL,
                new Date('2026-07-20T12:00:00Z'),
            ),
        ).rejects.toMatchObject({
            name: 'AppError',
            message: 'Pacote do cliente está esgotado.',
            statusCode: 400,
        });

        expect(tx.pacoteClienteServico.update).not.toHaveBeenCalled();
    });

    it('job ignora saldo esgotado sem debitar ou manter claim', async () => {
        const tx = configurarTransacao({ id: 'saldo-1' });
        tx.$queryRaw.mockResolvedValueOnce([
            { id: 'saldo-1', quantidadeRestante: 0 },
        ]);

        await expect(
            concluirComPacote(
                'agendamento-1',
                'pacote-cliente-1',
                'servico-1',
                OrigemConclusaoAgendamento.AUTOMATICO,
                new Date('2026-07-20T12:00:00Z'),
            ),
        ).resolves.toMatchObject({ estado: 'SALDO_ESGOTADO' });

        expect(tx.agendamento.updateMany).toHaveBeenCalledTimes(1);
        expect(tx.pacoteClienteServico.update).not.toHaveBeenCalled();
    });

    it('bloqueia estorno antes de alterar dados quando existe outro pacote ativo', async () => {
        const tx = configurarTransacao({ id: 'saldo-1' });
        configurarEstorno(tx, null);
        tx.pacoteCliente.findFirst.mockResolvedValue({ id: 'outro-pacote' });

        await expect(
            estornarConclusaoAutomatica(
                'agendamento-1',
                new Date('2026-07-20T12:00:00Z'),
                48,
            ),
        ).rejects.toMatchObject({
            message:
                'Não é possível estornar: cliente já possui outro pacote ativo.',
            statusCode: 409,
        });

        expect(tx.agendamento.updateMany).not.toHaveBeenCalled();
        expect(tx.pacoteClienteServico.update).not.toHaveBeenCalled();
    });

    it('devolve crédito e reativa pacote finalizado ao estornar', async () => {
        const tx = configurarTransacao({ id: 'saldo-1' });
        configurarEstorno(tx, null);
        tx.agendamento.findUniqueOrThrow.mockResolvedValue({
            id: 'agendamento-1',
            status: StatusAgendamento.CANCELADO,
            concluido: false,
        });

        await expect(
            estornarConclusaoAutomatica(
                'agendamento-1',
                new Date('2026-07-20T12:00:00Z'),
                48,
            ),
        ).resolves.toMatchObject({
            id: 'agendamento-1',
            status: StatusAgendamento.CANCELADO,
            concluido: false,
        });

        expect(tx.agendamento.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    status: StatusAgendamento.CANCELADO,
                    concluido: false,
                    concluidoEm: null,
                    concluidoPor: null,
                    numeroNoPacote: null,
                }),
            }),
        );
        expect(tx.pacoteClienteServico.update).toHaveBeenCalledWith({
            where: { id: 'saldo-1' },
            data: { quantidadeRestante: { increment: 1 } },
        });
        expect(tx.pacoteCliente.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: {
                    id: 'pacote-cliente-1',
                    status: 'FINALIZADO',
                },
                data: { status: 'ATIVO' },
            }),
        );

        const sql = tx.$queryRaw.mock.calls.map(
            ([query]) => (query as { sql: string }).sql,
        );
        expect(sql[0]).toContain('FROM "clientes"');
        expect(sql[1]).toContain('FROM "agendamentos"');
        expect(sql[2]).toContain('FROM "pacotes_clientes_servicos"');
    });

    it('cancela renovação ativa sem uso e reativa ciclo anterior', async () => {
        const tx = configurarTransacao({ id: 'saldo-1' });
        configurarEstorno(
            tx,
            { id: 'renovacao-1', status: StatusPacoteCliente.ATIVO },
            [{ quantidadeTotal: 3, quantidadeRestante: 3 }],
        );

        await estornarConclusaoAutomatica(
            'agendamento-1',
            new Date('2026-07-20T12:00:00Z'),
            48,
        );

        expect(tx.pacoteCliente.updateMany).toHaveBeenNthCalledWith(1, {
            where: {
                id: 'renovacao-1',
                renovadoDeId: 'pacote-cliente-1',
                status: StatusPacoteCliente.ATIVO,
            },
            data: {
                status: StatusPacoteCliente.CANCELADO,
                renovadoDeId: null,
            },
        });
        expect(tx.pacoteCliente.updateMany).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({
                where: {
                    id: 'pacote-cliente-1',
                    status: StatusPacoteCliente.FINALIZADO,
                },
                data: { status: StatusPacoteCliente.ATIVO },
            }),
        );

        const sql = tx.$queryRaw.mock.calls.map(
            ([query]) => (query as { sql: string }).sql,
        );
        expect(sql[0]).toContain('FROM "clientes"');
        expect(sql[1]).toContain('FROM "agendamentos"');
        expect(sql[2]).toContain('FROM "pacotes_clientes_servicos"');
        expect(sql[3]).toContain('FROM "pacotes_clientes_servicos"');
    });

    it('bloqueia estorno quando renovação consumiu saldo', async () => {
        const tx = configurarTransacao({ id: 'saldo-1' });
        configurarEstorno(
            tx,
            { id: 'renovacao-1', status: StatusPacoteCliente.ATIVO },
            [{ quantidadeTotal: 3, quantidadeRestante: 2 }],
        );

        await expect(
            estornarConclusaoAutomatica(
                'agendamento-1',
                new Date('2026-07-20T12:00:00Z'),
                48,
            ),
        ).rejects.toMatchObject({
            message:
                'Não é possível estornar: a renovação já possui uso ou agendamento vinculado não cancelado. Desfaça a renovação antes de estornar.',
            statusCode: 409,
        });
        expect(tx.agendamento.updateMany).not.toHaveBeenCalled();
    });

    it('bloqueia estorno quando renovação tem agendamento não cancelado', async () => {
        const tx = configurarTransacao({ id: 'saldo-1' });
        configurarEstorno(
            tx,
            { id: 'renovacao-1', status: StatusPacoteCliente.ATIVO },
            [{ quantidadeTotal: 3, quantidadeRestante: 3 }],
            1,
        );

        await expect(
            estornarConclusaoAutomatica(
                'agendamento-1',
                new Date('2026-07-20T12:00:00Z'),
                48,
            ),
        ).rejects.toMatchObject({ statusCode: 409 });
        expect(tx.agendamento.count).toHaveBeenCalledWith({
            where: {
                pacoteClienteId: 'renovacao-1',
                status: { not: StatusAgendamento.CANCELADO },
            },
        });
    });

    it('permite renovação cancelada e preserva renovadoDeId', async () => {
        const tx = configurarTransacao({ id: 'saldo-1' });
        configurarEstorno(tx, {
            id: 'renovacao-1',
            status: StatusPacoteCliente.CANCELADO,
        });

        await expect(
            estornarConclusaoAutomatica(
                'agendamento-1',
                new Date('2026-07-20T12:00:00Z'),
                48,
            ),
        ).resolves.toBeDefined();

        expect(tx.pacoteCliente.updateMany).toHaveBeenCalledOnce();
        expect(tx.pacoteCliente.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: {
                    id: 'pacote-cliente-1',
                    status: StatusPacoteCliente.FINALIZADO,
                },
            }),
        );
    });

    it('bloqueia estorno quando renovação está finalizada', async () => {
        const tx = configurarTransacao({ id: 'saldo-1' });
        configurarEstorno(tx, {
            id: 'renovacao-1',
            status: StatusPacoteCliente.FINALIZADO,
        });

        await expect(
            estornarConclusaoAutomatica(
                'agendamento-1',
                new Date('2026-07-20T12:00:00Z'),
                48,
            ),
        ).rejects.toMatchObject({
            message: 'Não é possível estornar: a renovação já foi finalizada.',
            statusCode: 409,
        });
        expect(tx.pacoteCliente.updateMany).not.toHaveBeenCalled();
    });

    it('aborta se cliente do agendamento mudou após pré-leitura', async () => {
        const tx = configurarTransacao({ id: 'saldo-1' });
        configurarEstorno(tx, null, [], 0, 'cliente-2');

        await expect(
            estornarConclusaoAutomatica(
                'agendamento-1',
                new Date('2026-07-20T12:00:00Z'),
                48,
            ),
        ).rejects.toMatchObject({
            message:
                'Não é possível estornar: cliente do agendamento mudou durante a operação. Tente novamente.',
            statusCode: 409,
        });
        expect(tx.pacoteCliente.findUnique).not.toHaveBeenCalled();
    });
});

describe('agendamento.repository.validarSobreposicaoNaTransacao', () => {
    const inicio = new Date('2026-07-24T13:00:00.000Z');
    const fim = new Date('2026-07-24T13:30:00.000Z');

    function criarTx(intervalos: object[]) {
        return {
            agendamento: {
                findMany: vi.fn().mockResolvedValue(intervalos),
            },
            $queryRaw: vi.fn().mockResolvedValue([]),
            $executeRaw: vi.fn().mockResolvedValue(1),
        };
    }

    it('mantém conflito sem permissão e inclui CONFLITO_HORARIO', async () => {
        const tx = criarTx([
            {
                clienteId: 'cliente-2',
                dataHoraInicio: new Date('2026-07-24T12:30:00.000Z'),
                dataHoraFim: new Date('2026-07-24T13:15:00.000Z'),
            },
        ]);

        await expect(
            validarSobreposicaoNaTransacao(tx as never, {
                dataHoraInicio: inicio,
                dataHoraFim: fim,
                clienteId: 'cliente-1',
            }),
        ).rejects.toMatchObject({
            statusCode: 409,
            details: { code: 'CONFLITO_HORARIO' },
        });
        expect(tx.agendamento.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    status: { not: StatusAgendamento.CANCELADO },
                }),
            }),
        );
    });

    it('permite um intervalo sobreposto quando a permissão está ativa', async () => {
        const tx = criarTx([
            {
                clienteId: 'cliente-2',
                dataHoraInicio: new Date('2026-07-24T12:30:00.000Z'),
                dataHoraFim: new Date('2026-07-24T13:15:00.000Z'),
            },
        ]);

        await expect(
            validarSobreposicaoNaTransacao(tx as never, {
                dataHoraInicio: inicio,
                dataHoraFim: fim,
                permitirEncaixe: true,
            }),
        ).resolves.toBe(true);
    });

    it('rejeita terceiro intervalo simultâneo com LIMITE_ENCAIXE', async () => {
        const tx = criarTx([
            {
                clienteId: 'cliente-2',
                dataHoraInicio: new Date('2026-07-24T12:00:00.000Z'),
                dataHoraFim: new Date('2026-07-24T13:20:00.000Z'),
            },
            {
                clienteId: 'cliente-3',
                dataHoraInicio: new Date('2026-07-24T13:10:00.000Z'),
                dataHoraFim: new Date('2026-07-24T14:00:00.000Z'),
            },
        ]);

        await expect(
            validarSobreposicaoNaTransacao(tx as never, {
                dataHoraInicio: inicio,
                dataHoraFim: fim,
                permitirEncaixe: true,
            }),
        ).rejects.toMatchObject({
            statusCode: 409,
            details: { code: 'LIMITE_ENCAIXE' },
        });
    });

    it('adquire os locks dos dias locais em ordem crescente numa única consulta', async () => {
        const tx = criarTx([]);
        await bloquearDiasAgendaNaTransacao(tx as never, [
            new Date('2026-07-25T13:00:00.000Z'),
            new Date('2026-07-24T13:00:00.000Z'),
            new Date('2026-07-25T14:00:00.000Z'),
        ]);

        expect(tx.$executeRaw).toHaveBeenCalledOnce();
        const [query] = tx.$executeRaw.mock.calls[0] as unknown as [
            { values: unknown[] },
        ];
        const dias = query.values[1] as number[];
        expect(dias).toHaveLength(2);
        expect(dias[1]).toBe(dias[0] + 1);
    });
});

describe('agendamento.repository lote em consultas únicas', () => {
    const horario = (dia: number) => ({
        dataHoraInicio: new Date(Date.UTC(2027, 0, dia, 20)),
        dataHoraFim: new Date(Date.UTC(2027, 0, dia, 20, 30)),
    });
    const item = (dia: number) => ({
        clienteId: 'cliente-1',
        servicoId: 'servico-1',
        origem: OrigemAgendamento.PAINEL,
        loteId: 'lote-1',
        status: StatusAgendamento.AGENDADO,
        ...horario(dia),
    });
    const criarTxLote = (quantidadeTotal: number, ocupados: number[]) => ({
        $queryRaw: vi
            .fn()
            .mockResolvedValueOnce([{ quantidadeTotal, usosAnteriores: 1 }])
            .mockResolvedValueOnce(
                ocupados.map((numeroNoPacote) => ({ numeroNoPacote })),
            ),
        agendamento: {
            findMany: vi.fn().mockResolvedValue([]),
            createManyAndReturn: vi.fn(
                async ({ data }: { data: ReturnType<typeof item>[] }) =>
                    data
                        .map((dados, indice) => ({ ...dados, id: `ag-${indice}` }))
                        .reverse(),
            ),
        },
    });

    it('busca a ocupação de todos os horários em uma consulta', async () => {
        const tx = criarTxLote(20, []);
        const intervalos = Array.from({ length: 20 }, (_, i) => horario(i + 1));

        await listarOcupacaoNosIntervalos(intervalos, tx as never);

        expect(tx.agendamento.findMany).toHaveBeenCalledOnce();
        const [args] = tx.agendamento.findMany.mock.calls[0];
        expect(args.where.status).toEqual({ not: StatusAgendamento.CANCELADO });
        expect(args.where.OR).toHaveLength(20);
        expect(args.where.OR[0]).toEqual({
            dataHoraInicio: { lt: intervalos[0].dataHoraFim },
            dataHoraFim: { gt: intervalos[0].dataHoraInicio },
        });
    });

    it('numera pulando os ocupados e devolve na ordem pedida', async () => {
        const tx = criarTxLote(6, [3]);

        const criados = await criarLoteComNumerosNoPacoteNaTransacao(
            tx as never,
            [item(5), item(12), item(19)],
            'pacote-cliente-1',
            'servico-1',
        );

        expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
        expect(tx.agendamento.createManyAndReturn).toHaveBeenCalledOnce();
        const [{ data }] = tx.agendamento.createManyAndReturn.mock.calls[0];
        expect(
            data.map((d) => (d as { numeroNoPacote?: number }).numeroNoPacote),
        ).toEqual([2, 4, 5]);
        expect(criados.map(({ id }) => id)).toEqual(['ag-0', 'ag-1', 'ag-2']);
    });

    it('não insere nada quando faltam números livres', async () => {
        const tx = criarTxLote(3, [2]);

        await expect(
            criarLoteComNumerosNoPacoteNaTransacao(
                tx as never,
                [item(5), item(12)],
                'pacote-cliente-1',
                'servico-1',
            ),
        ).rejects.toMatchObject({
            statusCode: 400,
            message: expect.stringContaining('Todos os 2 usos restantes'),
        });
        expect(tx.agendamento.createManyAndReturn).not.toHaveBeenCalled();
    });

    it('traduz violação da constraint de sobreposição em conflito', async () => {
        const tx = criarTxLote(6, []);
        tx.agendamento.createManyAndReturn.mockRejectedValueOnce({
            cause: { code: '23P01' },
        });

        await expect(
            criarLoteComNumerosNoPacoteNaTransacao(
                tx as never,
                [item(5)],
                'pacote-cliente-1',
                'servico-1',
            ),
        ).rejects.toMatchObject({
            statusCode: 409,
            details: { code: 'CONFLITO_HORARIO' },
        });
    });
});

describe('agendamento.repository.isViolacaoDeSobreposicao', () => {
    it('reconhece SQLSTATE 23P01 e o nome da constraint em causas aninhadas', () => {
        expect(
            isViolacaoDeSobreposicao({
                cause: { code: '23P01' },
            }),
        ).toBe(true);
        expect(
            isViolacaoDeSobreposicao({
                meta: { message: 'sem_sobreposicao_horario' },
            }),
        ).toBe(true);
        expect(isViolacaoDeSobreposicao({ code: '23505' })).toBe(false);
    });
});

describe('agendamento.repository.prepararEncaixeDaAtualizacaoNaTransacao', () => {
    const inicio = new Date('2026-07-24T13:00:00.000Z');
    const fim = new Date('2026-07-24T13:30:00.000Z');
    const dados = {
        clienteId: 'cliente-1',
        servicoId: 'servico-1',
        dataHoraInicio: inicio,
        dataHoraFim: fim,
        status: StatusAgendamento.AGENDADO,
    };

    describe('agendamento.repository confirmation timing', () => {
        it('emite fases fixas de lock, sobreposição e insert sem PII', async () => {
            vi.stubEnv('CONFIRMATION_TIMING_ENABLED', 'true');
            const info = vi.spyOn(console, 'info').mockImplementation(() => {});
            const tx = {
                $executeRaw: vi.fn().mockResolvedValue(1),
                agendamento: {
                    findMany: vi.fn().mockResolvedValue([]),
                    create: vi.fn().mockResolvedValue({ id: 'agendamento-1' }),
                },
            };

            try {
                await criarNaTransacao(tx as never, {
                    clienteId: 'cliente-privado',
                    servicoId: 'servico-1',
                    origem: OrigemAgendamento.WHATSAPP_IA,
                    dataHoraInicio: new Date('2026-07-24T13:00:00.000Z'),
                    dataHoraFim: new Date('2026-07-24T13:30:00.000Z'),
                    status: StatusAgendamento.AGENDADO,
                });

                const records = info.mock.calls
                    .filter(([event]) => event === 'confirmation_timing')
                    .map(([, fields]) => fields as Record<string, unknown>);
                expect(records.map((record) => record.phase)).toEqual([
                    'lock_dia',
                    'sobreposicao',
                    'insert',
                ]);
                expect(
                    records.every(
                        (record) =>
                            Object.keys(record).sort().join(',') ===
                            'durationMs,phase',
                    ),
                ).toBe(true);
                expect(JSON.stringify(records)).not.toContain(
                    'cliente-privado',
                );
            } finally {
                info.mockRestore();
                vi.unstubAllEnvs();
            }
        });
    });

    function criarTxUpdate(intervalos: object[]) {
        return {
            agendamento: {
                findMany: vi.fn().mockResolvedValue(intervalos),
                findUnique: vi.fn(),
            },
            $queryRaw: vi.fn().mockResolvedValue([]),
            $executeRaw: vi.fn().mockResolvedValue(1),
        };
    }

    it('preserva true quando horário, serviço e duração não mudaram', async () => {
        const tx = criarTxUpdate([
            {
                clienteId: 'cliente-2',
                dataHoraInicio: new Date('2026-07-24T12:30:00.000Z'),
                dataHoraFim: new Date('2026-07-24T13:15:00.000Z'),
            },
        ]);
        tx.agendamento.findUnique
            .mockResolvedValueOnce({ dataHoraInicio: inicio, encaixe: true })
            .mockResolvedValueOnce({ dataHoraInicio: inicio, encaixe: true });

        await expect(
            prepararEncaixeDaAtualizacaoNaTransacao(
                tx as never,
                'agendamento-1',
                dados,
                { recalcular: false, permitirEncaixe: false },
            ),
        ).resolves.toBe(true);
    });

    it('zera um encaixe preservado quando o horário está livre', async () => {
        const tx = criarTxUpdate([]);
        tx.agendamento.findUnique
            .mockResolvedValueOnce({ dataHoraInicio: inicio, encaixe: true })
            .mockResolvedValueOnce({ dataHoraInicio: inicio, encaixe: true });

        await expect(
            prepararEncaixeDaAtualizacaoNaTransacao(
                tx as never,
                'agendamento-1',
                dados,
                { recalcular: false, permitirEncaixe: false },
            ),
        ).resolves.toBe(false);
    });

    it('ativa com sobreposição permitida e zera quando o novo horário está livre', async () => {
        const tx = criarTxUpdate([
            {
                clienteId: 'cliente-2',
                dataHoraInicio: new Date('2026-07-24T12:30:00.000Z'),
                dataHoraFim: new Date('2026-07-24T13:15:00.000Z'),
            },
        ]);
        tx.agendamento.findUnique
            .mockResolvedValueOnce({ dataHoraInicio: inicio, encaixe: false })
            .mockResolvedValueOnce({ dataHoraInicio: inicio, encaixe: false });

        await expect(
            prepararEncaixeDaAtualizacaoNaTransacao(
                tx as never,
                'agendamento-1',
                dados,
                { recalcular: true, permitirEncaixe: true },
            ),
        ).resolves.toBe(true);

        tx.agendamento.findMany.mockResolvedValueOnce([]);
        tx.agendamento.findUnique
            .mockResolvedValueOnce({ dataHoraInicio: inicio, encaixe: true })
            .mockResolvedValueOnce({ dataHoraInicio: inicio, encaixe: true });
        await expect(
            prepararEncaixeDaAtualizacaoNaTransacao(
                tx as never,
                'agendamento-1',
                dados,
                { recalcular: true, permitirEncaixe: true },
            ),
        ).resolves.toBe(false);
    });
});

describe('agendamento.repository.concluirComPacote renovação automática', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('RENOVACAO_AUTOMATICA_ENABLED', 'false');
        vi.mocked(
            pacoteRepository.bloquearParaCriacaoNaTransacao,
        ).mockResolvedValue({ id: 'pacote-1', arquivadoEm: null });
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    it('renova com snapshot de serviços e zera usos anteriores', async () => {
        vi.stubEnv('RENOVACAO_AUTOMATICA_ENABLED', 'true');
        const tx = configurarTransacao({ id: 'saldo-1' });
        const concluidoEm = new Date('2026-07-20T12:00:00Z');
        tx.$queryRaw
            .mockReset()
            .mockResolvedValueOnce([{ id: 'cliente-1' }])
            .mockResolvedValueOnce([{ id: 'saldo-1', quantidadeRestante: 1 }]);
        tx.pacoteCliente.findUnique
            .mockResolvedValueOnce({
                clienteId: 'cliente-1',
                pacoteId: 'pacote-1',
            })
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({ id: 'pacote-cliente-novo' });
        tx.pacoteClienteServico.findMany.mockResolvedValue([
            {
                servicoId: 'servico-1',
                quantidadeTotal: 4,
                usosAnteriores: 3,
            },
            {
                servicoId: 'servico-2',
                quantidadeTotal: 2,
                usosAnteriores: 1,
            },
        ]);
        tx.pacoteClienteServico.count.mockResolvedValue(0);

        const resultado = await concluirComPacote(
            'agendamento-1',
            'pacote-cliente-antigo',
            'servico-1',
            OrigemConclusaoAgendamento.MANUAL,
            concluidoEm,
        );

        expect(resultado.renovacao).toEqual({
            criada: true,
            pacoteClienteId: 'pacote-cliente-novo',
        });
        expect(tx.pacoteCliente.createMany).toHaveBeenCalledWith({
            data: [
                {
                    clienteId: 'cliente-1',
                    pacoteId: 'pacote-1',
                    renovadoDeId: 'pacote-cliente-antigo',
                    dataInicio: concluidoEm,
                    status: 'ATIVO',
                },
            ],
            skipDuplicates: true,
        });
        expect(
            pacoteRepository.bloquearParaCriacaoNaTransacao,
        ).toHaveBeenCalledWith(tx, 'pacote-1');
        expect(tx.pacoteClienteServico.createMany).toHaveBeenCalledWith({
            data: [
                {
                    pacoteClienteId: 'pacote-cliente-novo',
                    servicoId: 'servico-1',
                    quantidadeTotal: 4,
                    usosAnteriores: 0,
                    quantidadeRestante: 4,
                },
                {
                    pacoteClienteId: 'pacote-cliente-novo',
                    servicoId: 'servico-2',
                    quantidadeTotal: 2,
                    usosAnteriores: 0,
                    quantidadeRestante: 2,
                },
            ],
        });
        const sql = tx.$queryRaw.mock.calls.map(
            ([query]) => (query as { sql: string }).sql,
        );
        expect(sql[0]).toContain('FROM "clientes"');
        expect(sql[1]).toContain('FROM "pacotes_clientes_servicos"');
        expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
            tx.agendamento.updateMany.mock.invocationCallOrder[0],
        );
    });

    it('suprime e registra renovação ao concluir criação retroativa', async () => {
        vi.stubEnv('RENOVACAO_AUTOMATICA_ENABLED', 'true');
        const tx = configurarTransacao({ id: 'saldo-1' });
        tx.$queryRaw
            .mockReset()
            .mockResolvedValueOnce([{ id: 'saldo-1', quantidadeRestante: 1 }]);
        tx.pacoteClienteServico.count.mockResolvedValue(0);
        const log = vi.spyOn(console, 'info').mockImplementation(() => {});

        const resultado = await concluirComPacote(
            'agendamento-1',
            'pacote-cliente-1',
            'servico-1',
            OrigemConclusaoAgendamento.MANUAL,
            new Date('2026-07-20T12:00:00Z'),
            undefined,
            { suprimirRenovacaoAutomatica: true },
        );

        expect(resultado.renovacao).toEqual({
            criada: false,
            motivo: 'REGISTRO_RETROATIVO',
        });
        expect(tx.pacoteCliente.findUnique).not.toHaveBeenCalled();
        expect(tx.pacoteCliente.createMany).not.toHaveBeenCalled();
        expect(log).toHaveBeenCalledWith(
            JSON.stringify({
                evento: 'renovacao_automatica_pacote_suprimida',
                motivo: 'REGISTRO_RETROATIVO',
            }),
        );
        expect(JSON.stringify(log.mock.calls)).not.toContain('cliente-1');
    });

    it.each([
        ['flag desligada', false, null, null, 'FLAG_DESLIGADA'],
        [
            'outro vínculo ativo',
            true,
            { id: 'ativo' },
            null,
            'OUTRO_PACOTE_ATIVO',
        ],
        ['sem serviços', true, null, [], 'CICLO_SEM_SERVICOS'],
        ['já renovado', true, null, null, 'JA_RENOVADO'],
    ])(
        '%s não impede conclusão nem cria ciclo',
        async (_, habilitada, ativo, servicos, motivo) => {
            vi.stubEnv(
                'RENOVACAO_AUTOMATICA_ENABLED',
                habilitada ? 'true' : 'false',
            );
            const tx = configurarTransacao({ id: 'saldo-1' });
            tx.$queryRaw
                .mockReset()
                .mockResolvedValueOnce([{ id: 'cliente-1' }])
                .mockResolvedValueOnce([
                    { id: 'saldo-1', quantidadeRestante: 1 },
                ]);
            tx.pacoteCliente.findUnique.mockResolvedValue({
                clienteId: 'cliente-1',
                pacoteId: 'pacote-1',
            });
            if (motivo === 'JA_RENOVADO') {
                tx.pacoteCliente.findUnique
                    .mockResolvedValueOnce({
                        clienteId: 'cliente-1',
                        pacoteId: 'pacote-1',
                    })
                    .mockResolvedValueOnce({ id: 'renovacao-existente' });
            }
            tx.pacoteCliente.findFirst.mockResolvedValue(ativo);
            tx.pacoteClienteServico.findMany.mockResolvedValue(
                servicos ?? [{ servicoId: 'servico-1', quantidadeTotal: 4 }],
            );
            tx.pacoteCliente.createMany.mockResolvedValue({
                count: motivo === 'JA_RENOVADO' ? 0 : 1,
            });
            tx.pacoteClienteServico.count.mockResolvedValue(0);

            const resultado = await concluirComPacote(
                'agendamento-1',
                'pacote-cliente-antigo',
                'servico-1',
                OrigemConclusaoAgendamento.MANUAL,
                new Date('2026-07-20T12:00:00Z'),
            );

            expect(resultado.estado).toBe('CONCLUIDO');
            expect(resultado.renovacao).toEqual({ criada: false, motivo });
            expect(tx.pacoteCliente.createMany).toHaveBeenCalledTimes(
                motivo === 'FLAG_DESLIGADA' ||
                    motivo === 'OUTRO_PACOTE_ATIVO' ||
                    motivo === 'CICLO_SEM_SERVICOS' ||
                    motivo === 'JA_RENOVADO'
                    ? 0
                    : 1,
            );
        },
    );

    it('conclui ciclo arquivado sem renovar e registra evento seguro', async () => {
        vi.stubEnv('RENOVACAO_AUTOMATICA_ENABLED', 'true');
        const tx = configurarTransacao({ id: 'saldo-1' });
        tx.$queryRaw
            .mockReset()
            .mockResolvedValueOnce([{ id: 'cliente-1' }])
            .mockResolvedValueOnce([{ id: 'saldo-1', quantidadeRestante: 1 }]);
        tx.pacoteCliente.findUnique
            .mockResolvedValueOnce({
                clienteId: 'cliente-1',
                pacoteId: 'pacote-1',
            })
            .mockResolvedValueOnce(null);
        tx.pacoteClienteServico.findMany.mockResolvedValue([
            { servicoId: 'servico-1', quantidadeTotal: 4 },
        ]);
        tx.pacoteClienteServico.count.mockResolvedValue(0);
        tx.pacoteCliente.findUniqueOrThrow.mockResolvedValue({
            id: 'pacote-cliente-antigo',
            status: StatusPacoteCliente.FINALIZADO,
        });
        vi.mocked(
            pacoteRepository.bloquearParaCriacaoNaTransacao,
        ).mockResolvedValue({
            id: 'pacote-1',
            arquivadoEm: new Date('2026-07-01T00:00:00Z'),
        });
        const log = vi.spyOn(console, 'info').mockImplementation(() => {});

        const resultado = await concluirComPacote(
            'agendamento-1',
            'pacote-cliente-antigo',
            'servico-1',
            OrigemConclusaoAgendamento.AUTOMATICO,
            new Date('2026-07-20T12:00:00Z'),
        );

        expect(resultado.estado).toBe('CONCLUIDO');
        expect(resultado.pacoteCliente.status).toBe('FINALIZADO');
        expect(resultado.renovacao).toEqual({
            criada: false,
            motivo: 'PACOTE_ARQUIVADO',
        });
        expect(tx.pacoteCliente.createMany).not.toHaveBeenCalled();
        expect(tx.pacoteCliente.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: {
                    id: 'pacote-cliente-antigo',
                    status: StatusPacoteCliente.ATIVO,
                },
                data: { status: StatusPacoteCliente.FINALIZADO },
            }),
        );
        expect(log).toHaveBeenCalledWith(
            JSON.stringify({
                evento: 'renovacao_ignorada_pacote_arquivado',
                pacoteId: 'pacote-1',
                pacoteClienteId: 'pacote-cliente-antigo',
                quantidadeServicos: 1,
            }),
        );
        expect(JSON.stringify(log.mock.calls)).not.toContain('cliente-1');
    });

    it('flag ligada mantém conclusão normal enquanto ainda há saldo', async () => {
        vi.stubEnv('RENOVACAO_AUTOMATICA_ENABLED', 'true');
        const tx = configurarTransacao({ id: 'saldo-1' });
        tx.$queryRaw
            .mockReset()
            .mockResolvedValueOnce([{ id: 'cliente-1' }])
            .mockResolvedValueOnce([{ id: 'saldo-1', quantidadeRestante: 2 }]);
        tx.pacoteClienteServico.count.mockResolvedValue(1);

        const resultado = await concluirComPacote(
            'agendamento-1',
            'pacote-cliente-antigo',
            'servico-1',
            OrigemConclusaoAgendamento.MANUAL,
            new Date('2026-07-20T12:00:00Z'),
        );

        expect(resultado.estado).toBe('CONCLUIDO');
        expect(resultado.renovacao).toEqual({
            criada: false,
            motivo: 'SALDO_RESTANTE',
        });
        expect(tx.pacoteCliente.createMany).not.toHaveBeenCalled();
    });
});

describe('agendamento.repository.atualizarUsosAnteriores', () => {
    function configurarEdicao(saldo: {
        id: string;
        quantidadeTotal: number;
        usosAnteriores: number;
        quantidadeRestante: number;
    }) {
        const tx = configurarTransacao({ id: saldo.id });
        // 1ª consulta trava os agendamentos; a seguinte trava e lê o saldo.
        tx.$queryRaw.mockResolvedValueOnce([]).mockResolvedValue([saldo]);
        tx.pacoteCliente.findUnique.mockResolvedValue({ status: 'ATIVO' });
        return tx;
    }

    it('rejeita pacote não ativo', async () => {
        const tx = configurarEdicao({
            id: 'pcs-1',
            quantidadeTotal: 4,
            usosAnteriores: 1,
            quantidadeRestante: 2,
        });
        tx.pacoteCliente.findUnique.mockResolvedValue({ status: 'FINALIZADO' });

        await expect(
            atualizarUsosAnteriores('pacote-cliente-1', 'servico-1', 2),
        ).rejects.toMatchObject({ statusCode: 409 });
    });

    it('rejeita valor maior ou igual ao total', async () => {
        configurarEdicao({
            id: 'pcs-1',
            quantidadeTotal: 4,
            usosAnteriores: 1,
            quantidadeRestante: 3,
        });

        await expect(
            atualizarUsosAnteriores('pacote-cliente-1', 'servico-1', 4),
        ).rejects.toMatchObject({ statusCode: 400 });
    });

    it('renumera agendamentos que ocupavam os números afetados', async () => {
        const tx = configurarEdicao({
            id: 'pcs-1',
            quantidadeTotal: 4,
            usosAnteriores: 0,
            quantidadeRestante: 4,
        });
        tx.agendamento.findMany.mockResolvedValue([
            { id: 'ag-1', numeroNoPacote: 1 },
            { id: 'ag-2', numeroNoPacote: 3 },
        ]);

        await atualizarUsosAnteriores('pacote-cliente-1', 'servico-1', 1);

        expect(tx.agendamento.update).toHaveBeenCalledTimes(1);
        expect(tx.agendamento.update).toHaveBeenCalledWith({
            where: { id: 'ag-1' },
            data: { numeroNoPacote: 2 },
        });
    });

    it('rejeita quando os agendamentos não cabem no total', async () => {
        const tx = configurarEdicao({
            id: 'pcs-1',
            quantidadeTotal: 2,
            usosAnteriores: 0,
            quantidadeRestante: 2,
        });
        tx.agendamento.findMany.mockResolvedValue([
            { id: 'ag-1', numeroNoPacote: 1 },
            { id: 'ag-2', numeroNoPacote: 2 },
        ]);

        await expect(
            atualizarUsosAnteriores('pacote-cliente-1', 'servico-1', 1),
        ).rejects.toMatchObject({ statusCode: 409 });
        expect(tx.agendamento.update).not.toHaveBeenCalled();
        expect(tx.pacoteClienteServico.update).not.toHaveBeenCalled();
    });

    it('ajusta saldo e mantém pacote ativo no caminho feliz', async () => {
        const tx = configurarEdicao({
            id: 'pcs-1',
            quantidadeTotal: 4,
            usosAnteriores: 1,
            quantidadeRestante: 2,
        });

        await atualizarUsosAnteriores('pacote-cliente-1', 'servico-1', 2);

        expect(tx.pacoteClienteServico.update).toHaveBeenCalledWith({
            where: { id: 'pcs-1' },
            data: { usosAnteriores: 2, quantidadeRestante: 1 },
        });
        expect(tx.pacoteCliente.update).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { id: 'pacote-cliente-1' },
                data: { status: 'ATIVO' },
            }),
        );
    });

    it('rejeita saldo resultante fora do intervalo permitido', async () => {
        const tx = configurarEdicao({
            id: 'pcs-1',
            quantidadeTotal: 4,
            usosAnteriores: 1,
            quantidadeRestante: 4,
        });

        await expect(
            atualizarUsosAnteriores('pacote-cliente-1', 'servico-1', 0),
        ).rejects.toMatchObject({ statusCode: 409 });
        expect(tx.pacoteClienteServico.update).not.toHaveBeenCalled();
    });

    it('finaliza pacote quando edição zera todos os saldos', async () => {
        const tx = configurarEdicao({
            id: 'pcs-1',
            quantidadeTotal: 4,
            usosAnteriores: 1,
            quantidadeRestante: 2,
        });
        tx.pacoteClienteServico.count.mockResolvedValue(0);

        await atualizarUsosAnteriores('pacote-cliente-1', 'servico-1', 3);

        expect(tx.pacoteCliente.update).toHaveBeenCalledWith(
            expect.objectContaining({
                data: { status: 'FINALIZADO' },
            }),
        );
    });
});

describe('ordem de locks de agendamento', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('trava agendamento antes de reservar saldo durante remarcação', async () => {
        const tx = configurarTransacao({ id: 'saldo-1' });
        tx.$queryRaw
            .mockReset()
            .mockResolvedValueOnce([{ id: 'agendamento-1' }])
            .mockResolvedValueOnce([{ quantidadeTotal: 4, usosAnteriores: 0 }])
            .mockResolvedValueOnce([]);

        await atualizarComNumeroNoPacote(
            'agendamento-1',
            {
                clienteId: 'cliente-1',
                servicoId: 'servico-1',
                dataHoraInicio: new Date('2026-07-20T13:00:00Z'),
                dataHoraFim: new Date('2026-07-20T13:30:00Z'),
                status: StatusAgendamento.AGENDADO,
            },
            'pacote-cliente-1',
            'servico-1',
            null,
            StatusAgendamento.AGENDADO,
        );

        const sql = tx.$queryRaw.mock.calls.map(
            ([query]) => (query as { sql: string }).sql,
        );
        expect(sql[0]).toContain('FROM "agendamentos"');
        expect(sql[0]).toContain('FOR UPDATE');
        expect(sql[1]).toContain('FROM "pacotes_clientes_servicos"');
        expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
            tx.$queryRaw.mock.invocationCallOrder[1],
        );
        expect(tx.$queryRaw.mock.invocationCallOrder[1]).toBeLessThan(
            tx.agendamento.update.mock.invocationCallOrder[0],
        );
    });

    it('trava agendamento antes de reservar saldo ao vincular pacote', async () => {
        const tx = configurarTransacao({ id: 'saldo-1' });
        tx.$queryRaw
            .mockReset()
            .mockResolvedValueOnce([
                {
                    id: 'agendamento-1',
                    pacoteClienteId: 'pacote-cliente-antigo',
                    servicoId: 'servico-1',
                    status: StatusAgendamento.AGENDADO,
                    numeroNoPacote: null,
                },
            ])
            .mockResolvedValueOnce([{ quantidadeTotal: 4, usosAnteriores: 0 }])
            .mockResolvedValueOnce([]);

        await atualizarPacoteClienteId('agendamento-1', 'pacote-cliente-novo');

        const sql = tx.$queryRaw.mock.calls.map(
            ([query]) => (query as { sql: string }).sql,
        );
        expect(sql[0]).toContain('FROM "agendamentos"');
        expect(sql[0]).toContain('FOR UPDATE');
        expect(sql[1]).toContain('FROM "pacotes_clientes_servicos"');
        expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
            tx.$queryRaw.mock.invocationCallOrder[1],
        );
        expect(tx.$queryRaw.mock.invocationCallOrder[1]).toBeLessThan(
            tx.agendamento.update.mock.invocationCallOrder[0],
        );
    });
});

describe('agendamento.repository atualizar com pacote do catálogo', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('trava cliente, agendamento, catálogo e saldo nessa ordem', async () => {
        const tx = configurarTransacao({ id: 'saldo-1' });
        const eventos: string[] = [];
        tx.agendamento.findUnique.mockResolvedValueOnce({
            clienteId: 'cliente-1',
        });
        vi.mocked(
            clienteRepository.bloquearParaCriacaoDePacote,
        ).mockImplementationOnce(async () => {
            eventos.push('cliente');
            return true;
        });
        tx.$queryRaw.mockImplementation(async (query) => {
            const sql = (query as { sql: string }).sql;
            if (
                sql.includes('FROM "agendamentos"') &&
                sql.includes('FOR UPDATE')
            ) {
                eventos.push('agendamento');
                return [
                    {
                        clienteId: 'cliente-1',
                        pacoteClienteId: null,
                        status: StatusAgendamento.AGENDADO,
                        concluido: false,
                    },
                ];
            }
            if (sql.includes('FROM "pacotes_clientes_servicos"')) {
                if (sql.includes('SELECT "quantidadeTotal"')) {
                    eventos.push('saldo');
                    return [{ quantidadeTotal: 4, usosAnteriores: 0 }];
                }
                return [];
            }
            return [];
        });
        vi.mocked(
            pacoteRepository.bloquearParaCriacaoNaTransacao,
        ).mockImplementationOnce(async () => {
            eventos.push('catalogo');
            return { id: 'pacote-1', arquivadoEm: null };
        });

        await atualizarComPacoteDoCatalogoNaTransacao(
            tx as never,
            'agendamento-1',
            {
                clienteId: 'cliente-1',
                servicoId: 'servico-1',
                dataHoraInicio: new Date('2026-07-20T13:00:00Z'),
                dataHoraFim: new Date('2026-07-20T13:30:00Z'),
                status: StatusAgendamento.AGENDADO,
            },
            async (txAtual) => {
                await pacoteRepository.bloquearParaCriacaoNaTransacao(
                    txAtual as never,
                    'pacote-1',
                );
                return 'pacote-cliente-1';
            },
        );

        expect(eventos).toEqual([
            'cliente',
            'agendamento',
            'catalogo',
            'saldo',
        ]);
    });

    it('rejeita com conflito se clienteId mudar entre pré-leitura e lock', async () => {
        const tx = configurarTransacao({ id: 'saldo-1' });
        tx.agendamento.findUnique.mockResolvedValueOnce({
            clienteId: 'cliente-1',
        });
        vi.mocked(
            clienteRepository.bloquearParaCriacaoDePacote,
        ).mockResolvedValueOnce(true);
        tx.$queryRaw.mockReset().mockResolvedValueOnce([
            {
                clienteId: 'cliente-2',
                pacoteClienteId: null,
                status: StatusAgendamento.AGENDADO,
                concluido: false,
            },
        ]);
        const resolver = vi.fn(async () => 'pacote-cliente-1');

        await expect(
            atualizarComPacoteDoCatalogoNaTransacao(
                tx as never,
                'agendamento-1',
                {
                    clienteId: 'cliente-1',
                    servicoId: 'servico-1',
                    dataHoraInicio: new Date('2026-07-20T13:00:00Z'),
                    dataHoraFim: new Date('2026-07-20T13:30:00Z'),
                    status: StatusAgendamento.AGENDADO,
                },
                resolver,
            ),
        ).rejects.toMatchObject({
            statusCode: 409,
            message:
                'Cliente do agendamento mudou durante a edição. Tente novamente.',
        });
        expect(resolver).not.toHaveBeenCalled();
        expect(tx.agendamento.update).not.toHaveBeenCalled();
    });
});

describe('agendamento.repository reserva oportunista de pacote', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('retorna null quando não há número livre', async () => {
        const tx = configurarTransacao({ id: 'saldo-1' });
        tx.$queryRaw
            .mockReset()
            .mockResolvedValueOnce([{ quantidadeTotal: 1, usosAnteriores: 0 }])
            .mockResolvedValueOnce([{ numeroNoPacote: 1 }]);

        await expect(
            reservarNumeroNoPacoteOportunistaNaTransacao(
                tx as never,
                'pacote-cliente-1',
                'servico-1',
            ),
        ).resolves.toBeNull();

        expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    });

    it('reserva primeiro número livre', async () => {
        const tx = configurarTransacao({ id: 'saldo-1' });
        tx.$queryRaw
            .mockReset()
            .mockResolvedValueOnce([{ quantidadeTotal: 3, usosAnteriores: 0 }])
            .mockResolvedValueOnce([{ numeroNoPacote: 1 }]);

        await expect(
            reservarNumeroNoPacoteOportunistaNaTransacao(
                tx as never,
                'pacote-cliente-1',
                'servico-1',
            ),
        ).resolves.toBe(2);
    });

    it('propaga erro quando linha de saldo não existe', async () => {
        const tx = configurarTransacao(null);
        tx.$queryRaw.mockReset().mockResolvedValueOnce([]);

        await expect(
            reservarNumeroNoPacoteOportunistaNaTransacao(
                tx as never,
                'pacote-cliente-1',
                'servico-1',
            ),
        ).rejects.toMatchObject({ statusCode: 404 });
    });
});

describe('agendamento.repository.listarComFiltros', () => {
    const dataDe = new Date('2026-11-16T03:00:00.000Z');
    const dataAte = new Date('2026-11-17T03:00:00.000Z');

    it.each([
        [{ de: dataDe }, { dataHoraInicio: { gte: dataDe } }],
        [{ ate: dataAte }, { dataHoraInicio: { lt: dataAte } }],
        [
            { de: dataDe, ate: dataAte, clienteId: 'cliente-1' },
            {
                dataHoraInicio: { gte: dataDe, lt: dataAte },
                clienteId: 'cliente-1',
            },
        ],
        [{ clienteId: 'cliente-1' }, { clienteId: 'cliente-1' }],
    ])('aplica filtros AND e limites corretos %#', async (filtros, where) => {
        const findMany = vi.mocked(prisma.agendamento.findMany);
        findMany.mockResolvedValue([]);

        await expect(listarComFiltros(filtros as never)).resolves.toEqual([]);

        expect(findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where,
                orderBy: { dataHoraInicio: 'asc' },
                select: expect.objectContaining({
                    cliente: {
                        select: { id: true, nome: true, telefone: true },
                    },
                    servico: {
                        select: {
                            nome: true,
                            duracaoMinutos: true,
                            preco: true,
                        },
                    },
                }),
            }),
        );
    });

    it('retorna lista vazia e preserva encaixe e campos derivados', async () => {
        vi.mocked(prisma.agendamento.findMany).mockResolvedValue([
            {
                id: 'encaixe-1',
                servicoId: 'servico-1',
                origem: null,
                pacoteClienteId: 'pacote-cliente-1',
                numeroNoPacote: 2,
                loteId: null,
                encaixe: true,
                dataHoraInicio: dataDe,
                dataHoraFim: dataAte,
                status: StatusAgendamento.AGENDADO,
                concluido: false,
                concluidoEm: null,
                concluidoPor: null,
                cliente: { id: 'cliente-1', nome: 'Cliente' },
                servico: { nome: 'Corte', duracaoMinutos: 30, preco: null },
                pacoteCliente: {
                    servicos: [
                        {
                            servicoId: 'servico-1',
                            quantidadeTotal: 5,
                            usosAnteriores: 1,
                        },
                    ],
                },
                lembretes: [],
            },
        ] as never);

        const resultado = await listarComFiltros({ de: dataDe, ate: dataAte });

        expect(resultado[0]).toMatchObject({
            id: 'encaixe-1',
            encaixe: true,
            ultimoLembrete: null,
            totalServicoNoPacote: 5,
            usosAnteriores: 1,
        });
        expect(resultado[0]).not.toHaveProperty('pacoteCliente');
    });

    it('só mostra o lembrete enviado para o horário atual', async () => {
        const lembrete = {
            status: 'ACEITO',
            criadoEm: dataDe,
            aceitoEm: dataDe,
            motivoFalha: null,
        };
        const linha = (id: string, dataHoraAgendada: Date | null) => ({
            id,
            servicoId: 'servico-1',
            dataHoraInicio: dataDe,
            pacoteCliente: null,
            lembretes: [{ ...lembrete, dataHoraAgendada }],
        });
        vi.mocked(prisma.agendamento.findMany).mockResolvedValue([
            linha('mesmo-horario', new Date(dataDe)),
            linha('remarcado', dataAte),
            linha('registro-antigo', null),
        ] as never);

        const resultado = await listarComFiltros({ de: dataDe, ate: dataAte });

        expect(resultado.map((item) => item.ultimoLembrete)).toEqual([
            lembrete,
            null,
            lembrete,
        ]);
    });
});

describe('agendamento.repository.listarParaConclusaoAutomatica', () => {
    it('filtra vínculos não ativos antes de ordenar e limitar candidatos', async () => {
        const findMany = vi.mocked(prisma.agendamento.findMany);
        findMany.mockResolvedValue([
            {
                id: 'ativo-mais-antigo',
                pacoteClienteId: 'pc-ativo-1',
                servicoId: 'servico-1',
            },
        ] as never);

        await expect(
            listarParaConclusaoAutomatica(
                new Date('2026-07-20T00:00:00Z'),
                new Date('2026-07-21T00:00:00Z'),
                1,
            ),
        ).resolves.toEqual([
            {
                id: 'ativo-mais-antigo',
                pacoteClienteId: 'pc-ativo-1',
                servicoId: 'servico-1',
            },
        ]);
        expect(findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    pacoteCliente: { is: { status: 'ATIVO' } },
                }),
                orderBy: [{ dataHoraFim: 'asc' }, { id: 'asc' }],
                take: 1,
            }),
        );
    });
});

describe('agendamento.repository.listarPendentesParaAgendamentoAutoConclusao', () => {
    it('inclui campos persistidos e status do pacote no snapshot', async () => {
        const dataHoraInicio = new Date('2026-11-10T12:00:00.000Z');
        const dataHoraFim = new Date('2026-11-10T13:00:00.000Z');
        vi.mocked(prisma.agendamento.findMany).mockResolvedValue([
            {
                id: 'agendamento-1',
                pacoteClienteId: 'pacote-cliente-1',
                servicoId: 'servico-1',
                status: StatusAgendamento.CONFIRMADO,
                concluido: false,
                dataHoraInicio,
                dataHoraFim,
                pacoteCliente: { status: StatusPacoteCliente.ATIVO },
            },
        ] as never);
        const aPartirDe = new Date('2026-01-01T00:00:00.000Z');

        await expect(
            listarPendentesParaAgendamentoAutoConclusao(aPartirDe),
        ).resolves.toEqual([
            {
                id: 'agendamento-1',
                pacoteClienteId: 'pacote-cliente-1',
                servicoId: 'servico-1',
                status: StatusAgendamento.CONFIRMADO,
                concluido: false,
                dataHoraInicio,
                dataHoraFim,
                statusPacoteCliente: StatusPacoteCliente.ATIVO,
            },
        ]);
        expect(prisma.agendamento.findMany).toHaveBeenCalledWith({
            where: {
                pacoteClienteId: { not: null },
                concluido: false,
                status: { not: StatusAgendamento.CANCELADO },
                dataHoraInicio: { gte: aPartirDe },
            },
            select: {
                id: true,
                pacoteClienteId: true,
                servicoId: true,
                status: true,
                concluido: true,
                dataHoraInicio: true,
                dataHoraFim: true,
                pacoteCliente: { select: { status: true } },
            },
        });
    });
});

describe('agendamento.repository.listarSiblingsEditaveisDoLote', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('limita irmãos aos que já terminaram quando recebe horário de corte', async () => {
        const corte = new Date('2026-07-20T12:00:00Z');
        vi.mocked(prisma.agendamento.findMany).mockResolvedValue([] as never);

        await listarSiblingsEditaveisDoLote('lote-1', 'origem-1', corte);

        expect(prisma.agendamento.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    loteId: 'lote-1',
                    dataHoraFim: { lte: corte },
                }),
            }),
        );
    });
});

describe('agendamento.repository.trocarNumeroNoPacote', () => {
    function configurarTroca(
        usos: { id: string; numeroNoPacote: number }[],
        opcoes: { usosAnteriores?: number; status?: string } = {},
    ) {
        const tx = configurarTransacao({ id: 'pcs-1' });
        tx.$queryRaw.mockResolvedValue([]);
        tx.agendamento.findUnique.mockResolvedValue({
            pacoteClienteId: 'pacote-cliente-1',
            servicoId: 'servico-1',
        });
        tx.pacoteClienteServico.findUnique.mockResolvedValue({
            quantidadeTotal: 3,
            usosAnteriores: opcoes.usosAnteriores ?? 0,
            quantidadeRestante: 3,
            pacoteCliente: { status: opcoes.status ?? 'ATIVO' },
        });
        tx.agendamento.findMany.mockResolvedValue(usos);
        return tx;
    }

    it('troca os números quando o destino está ocupado', async () => {
        const tx = configurarTroca([
            { id: 'ag-1', numeroNoPacote: 1 },
            { id: 'ag-2', numeroNoPacote: 2 },
        ]);

        await trocarNumeroNoPacote('ag-1', 2);

        expect(tx.agendamento.update.mock.calls).toEqual([
            [{ where: { id: 'ag-2' }, data: { numeroNoPacote: 1 } }],
            [{ where: { id: 'ag-1' }, data: { numeroNoPacote: 2 } }],
        ]);
        expect(tx.pacoteClienteServico.update).not.toHaveBeenCalled();
    });

    it('move para número livre sem mexer nos demais', async () => {
        const tx = configurarTroca([{ id: 'ag-1', numeroNoPacote: 1 }]);

        await trocarNumeroNoPacote('ag-1', 3);

        expect(tx.agendamento.update.mock.calls).toEqual([
            [{ where: { id: 'ag-1' }, data: { numeroNoPacote: 3 } }],
        ]);
    });

    it.each([1, 4])('rejeita número %i fora do intervalo', async (numero) => {
        const tx = configurarTroca([{ id: 'ag-1', numeroNoPacote: 2 }], {
            usosAnteriores: 1,
        });

        await expect(
            trocarNumeroNoPacote('ag-1', numero),
        ).rejects.toMatchObject({ statusCode: 400 });
        expect(tx.agendamento.update).not.toHaveBeenCalled();
    });

    it('rejeita pacote cancelado', async () => {
        configurarTroca([{ id: 'ag-1', numeroNoPacote: 1 }], {
            status: 'CANCELADO',
        });

        await expect(trocarNumeroNoPacote('ag-1', 2)).rejects.toMatchObject({
            statusCode: 409,
        });
    });

    it('rejeita agendamento sem número no pacote', async () => {
        configurarTroca([]);

        await expect(trocarNumeroNoPacote('ag-1', 2)).rejects.toMatchObject({
            statusCode: 409,
        });
    });
});
