import {
    OrigemAgendamento,
    OrigemConclusaoAgendamento,
    Prisma,
    StatusAgendamento,
} from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../lib/app-error';
import {
    observarAutoConclusao,
    type AlteracaoAutoConclusao,
} from '../lib/auto-conclusao-events';

const notificationMock = vi.hoisted(() => ({
    enviarNotificacaoWhatsApp: vi.fn(),
}));
const googleSyncMock = vi.hoisted(() => {
    const state = { idsEnfileirados: [] as string[] };
    return {
        state,
        enfileirarSincronizacao: vi.fn(async (ids: string[]) => {
            if (process.env.GOOGLE_CALENDAR_SYNC_ENABLED === 'true') {
                state.idsEnfileirados.push(...ids);
            }
        }),
    };
});

vi.mock('../google-calendar/sync.service', () => googleSyncMock);

vi.mock('../repositories/agendamento.repository', () => ({
    criar: vi.fn(),
    criarNaTransacao: vi.fn(),
    criarComNumeroNoPacote: vi.fn(),
    criarComNumeroNoPacoteNaTransacao: vi.fn(),
    criarLoteComNumerosNoPacoteNaTransacao: vi.fn(),
    listarOcupacaoNosIntervalos: vi.fn(),
    criarEConcluirRetroativoComPacote: vi.fn(),
    bloquearDiasAgendaNaTransacao: vi.fn(),
    validarSobreposicaoNaTransacao: vi.fn(),
    prepararEncaixeDaAtualizacaoNaTransacao: vi.fn(),
    reservarNumeroNoPacoteOportunistaNaTransacao: vi.fn(),
    listarTodos: vi.fn(),
    buscarPorId: vi.fn(),
    buscarConflito: vi.fn(),
    atualizar: vi.fn(),
    atualizarNaTransacao: vi.fn(),
    atualizarComNumeroNoPacoteNaTransacao: vi.fn(),
    cancelar: vi.fn(),
    concluirComPacote: vi.fn(),
    estornarConclusaoAutomatica: vi.fn(),
    listarParaConclusaoAutomatica: vi.fn(),
    atualizarPacoteClienteId: vi.fn(),
    contarAtivosPorClienteId: vi.fn(),
    contarAtivosPorServicoId: vi.fn(),
    excluirCanceladosPorClienteId: vi.fn(),
    excluirCanceladosPorServicoId: vi.fn(),
    listarSiblingsEditaveisDoLote: vi.fn(),
    atualizarComNumeroNoPacote: vi.fn(),
    atualizarComPacoteDoCatalogoNaTransacao: vi.fn(),
    contarNaoCanceladosPorPacoteEServico: vi.fn(),
}));

vi.mock('../repositories/loteAgendamento.repository', () => ({
    criar: vi.fn(),
    buscarPorId: vi.fn(),
}));

vi.mock('../repositories/bloqueio.repository', () => ({
    buscarConflito: vi.fn(),
    buscarConflitoEmLista: vi.fn().mockReturnValue(null),
    listarTodos: vi.fn(),
}));

vi.mock('../repositories/cliente.repository', () => ({
    buscarPorId: vi.fn(),
    bloquearParaCriacaoDePacote: vi.fn(),
}));

vi.mock('../repositories/pacote.repository', () => ({
    bloquearParaCriacaoNaTransacao: vi.fn(),
}));

vi.mock('../repositories/servico.repository', () => ({
    buscarPorId: vi.fn(),
}));

vi.mock('../repositories/pacoteCliente.repository', () => ({
    buscarPorId: vi.fn(),
    buscarAtivoPorClienteId: vi.fn(),
    criarNaTransacao: vi.fn(),
    transacionar: vi.fn(),
}));

vi.mock('../repositories/horarioFuncionamento.repository', () => ({
    listarTodos: vi.fn(),
}));

vi.mock('./gemini.service', () => ({
    sendWhatsAppText: vi.fn(),
    addToHistory: vi.fn(),
}));

vi.mock('./whatsapp-notification.service', () => notificationMock);

import * as agendamentoRepository from '../repositories/agendamento.repository';
import * as loteAgendamentoRepository from '../repositories/loteAgendamento.repository';
import * as bloqueioRepository from '../repositories/bloqueio.repository';
import * as clienteRepository from '../repositories/cliente.repository';
import * as pacoteRepository from '../repositories/pacote.repository';
import * as servicoRepository from '../repositories/servico.repository';
import * as pacoteClienteRepository from '../repositories/pacoteCliente.repository';
import * as horarioFuncionamentoRepository from '../repositories/horarioFuncionamento.repository';
import { enfileirarSincronizacao } from '../google-calendar/sync.service';
import * as geminiService from './gemini.service';
import * as agendamentoService from './agendamento.service';

describe('origemParaPersistencia', () => {
    it('converte origem de regras para enum persistido', () => {
        expect(agendamentoService.origemParaPersistencia('PAINEL')).toBe(
            OrigemAgendamento.PAINEL,
        );
        expect(agendamentoService.origemParaPersistencia('GEMINI')).toBe(
            OrigemAgendamento.WHATSAPP_IA,
        );
    });
});

const clienteBase = {
    id: 'cliente-1',
    nome: 'João Silva',
    telefone: '11999999999',
    optOutMarketingEm: null,
    createdAt: new Date('2026-07-20T00:00:00Z'),
};

const servicoBase = {
    id: 'servico-1',
    nome: 'Corte masculino',
    duracaoMinutos: 30,
    preco: null,
    permiteExtensaoFechamento: false,
    ehAdicional: false,
    aceitaAdicional: false,
};

const agendamentoAtual = {
    id: 'agendamento-1',
    clienteId: clienteBase.id,
    servicoId: servicoBase.id,
    origem: null,
    pacoteClienteId: null,
    loteId: null,
    precoUnitario: null,
    dataHoraInicio: new Date('2026-07-20T09:00:00-03:00'),
    dataHoraFim: new Date('2026-07-20T09:30:00-03:00'),
    encaixe: false,
    status: StatusAgendamento.AGENDADO,
    concluido: false,
    createdAt: new Date('2026-07-20T00:00:00Z'),
    updatedAt: new Date('2026-07-20T00:00:00Z'),
    cliente: clienteBase,
    servico: servicoBase,
};

const transacaoMock = {
    pacote: { findUnique: vi.fn() },
    agendamento: { count: vi.fn(), findFirst: vi.fn() },
    servico: { findUnique: vi.fn() },
};

function mockarDependenciasPadrao(
    almocoPorDia: Partial<Record<number, [number, number] | null>> = {},
) {
    vi.mocked(clienteRepository.buscarPorId).mockResolvedValue(clienteBase);
    vi.mocked(servicoRepository.buscarPorId).mockResolvedValue(servicoBase);
    vi.mocked(agendamentoRepository.buscarConflito).mockResolvedValue(null);
    vi.mocked(bloqueioRepository.buscarConflito).mockResolvedValue(null);
    vi.mocked(horarioFuncionamentoRepository.listarTodos).mockResolvedValue(
        [1, 2, 3, 4, 5]
            .map((diaSemana) => ({
                id: `horario-${diaSemana}`,
                diaSemana,
                horaAberturaMinutos: 540,
                horaFechamentoMinutos: 1200,
                almocoInicioMinutos:
                    almocoPorDia[diaSemana] === null
                        ? null
                        : (almocoPorDia[diaSemana]?.[0] ?? 690),
                almocoFimMinutos:
                    almocoPorDia[diaSemana] === null
                        ? null
                        : (almocoPorDia[diaSemana]?.[1] ?? 720),
                limiteExtensaoMinutos: [4, 5].includes(diaSemana) ? 1230 : null,
                ultimoInicioExtensaoMinutos: [4, 5].includes(diaSemana)
                    ? 1170
                    : null,
                updatedAt: new Date('2026-07-20T00:00:00Z'),
            }))
            .concat({
                id: 'horario-6',
                diaSemana: 6,
                horaAberturaMinutos: 480,
                horaFechamentoMinutos: 1020,
                almocoInicioMinutos: 690,
                almocoFimMinutos: 720,
                limiteExtensaoMinutos: null,
                ultimoInicioExtensaoMinutos: null,
                updatedAt: new Date('2026-07-20T00:00:00Z'),
            }),
    );
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-20T12:00:00Z'));
    vi.stubEnv('MIN_ANTECEDENCIA_MINUTOS', '60');
    vi.stubEnv('OFERTA_FOLGA_MINUTOS', '0');
    vi.stubEnv('AUTO_CONCLUSAO_ENABLED', 'false');
    vi.stubEnv('VINCULO_AUTOMATICO_WHATSAPP_ENABLED', 'false');
    vi.clearAllMocks();
    googleSyncMock.state.idsEnfileirados.length = 0;
    notificationMock.enviarNotificacaoWhatsApp.mockResolvedValue(
        'Mensagem de notificação',
    );
    vi.mocked(enfileirarSincronizacao).mockImplementation(async (ids) => {
        if (process.env.GOOGLE_CALENDAR_SYNC_ENABLED === 'true') {
            googleSyncMock.state.idsEnfileirados.push(...ids);
        }
        return { total: ids.length, falhas: 0 };
    });
    vi.mocked(clienteRepository.bloquearParaCriacaoDePacote).mockResolvedValue(
        true,
    );
    vi.mocked(
        pacoteRepository.bloquearParaCriacaoNaTransacao,
    ).mockResolvedValue({ id: 'pacote-1', arquivadoEm: null });
    vi.mocked(pacoteClienteRepository.transacionar).mockImplementation(
        (operation) => operation(transacaoMock as never),
    );
    vi.mocked(
        agendamentoRepository.bloquearDiasAgendaNaTransacao,
    ).mockResolvedValue(undefined);
    vi.mocked(
        agendamentoRepository.validarSobreposicaoNaTransacao,
    ).mockResolvedValue(false);
    vi.mocked(
        agendamentoRepository.listarOcupacaoNosIntervalos,
    ).mockResolvedValue([]);
    vi.mocked(
        agendamentoRepository.criarLoteComNumerosNoPacoteNaTransacao,
    ).mockImplementation(async (_tx, itens, pacoteClienteId, servicoId) =>
        itens.map((item, indice) => ({
            id: `agendamento-lote-${indice + 1}`,
            pacoteClienteId,
            servicoId,
            status: StatusAgendamento.AGENDADO,
            concluido: false,
            dataHoraInicio: item.dataHoraInicio,
            dataHoraFim: item.dataHoraFim,
        })),
    );
    vi.mocked(
        agendamentoRepository.prepararEncaixeDaAtualizacaoNaTransacao,
    ).mockResolvedValue(false);
    vi.mocked(agendamentoRepository.atualizarNaTransacao).mockImplementation(
        (_tx, id, dados) => agendamentoRepository.atualizar(id, dados),
    );
    vi.mocked(
        agendamentoRepository.atualizarComNumeroNoPacoteNaTransacao,
    ).mockImplementation((_tx, id, dados, pacoteClienteId) =>
        agendamentoRepository.atualizarComNumeroNoPacote(
            id,
            dados,
            pacoteClienteId,
            dados.servicoId,
            null,
            dados.status ?? StatusAgendamento.AGENDADO,
        ),
    );
    vi.mocked(agendamentoRepository.atualizar).mockResolvedValue(
        agendamentoAtual,
    );
    vi.mocked(
        agendamentoRepository.atualizarComNumeroNoPacote,
    ).mockResolvedValue(agendamentoAtual);
    transacaoMock.agendamento.count.mockResolvedValue(0);
    transacaoMock.agendamento.findFirst.mockResolvedValue(null);
    transacaoMock.servico.findUnique.mockResolvedValue(servicoBase);
    vi.mocked(bloqueioRepository.listarTodos).mockResolvedValue([]);
    mockarDependenciasPadrao();
});

afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
});

describe('agendamento.service.criar', () => {
    it('loads client and service in parallel without changing creation', async () => {
        let clienteIniciada = false;
        let servicoIniciado = false;
        vi.mocked(clienteRepository.buscarPorId).mockImplementation(
            async () => {
                clienteIniciada = true;
                await Promise.resolve();
                expect(servicoIniciado).toBe(true);
                return clienteBase;
            },
        );
        vi.mocked(servicoRepository.buscarPorId).mockImplementation(
            async () => {
                servicoIniciado = true;
                await Promise.resolve();
                expect(clienteIniciada).toBe(true);
                return servicoBase;
            },
        );
        vi.mocked(agendamentoRepository.criar).mockResolvedValue(
            agendamentoAtual,
        );

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-24T13:00:00-03:00',
            }),
        ).resolves.toBeDefined();
    });

    it('starts conflict, schedule, and block reads together but preserves conflict precedence', async () => {
        let configuracaoIniciada = false;
        let bloqueioIniciado = false;
        vi.mocked(agendamentoRepository.buscarConflito).mockImplementation(
            async () => {
                await Promise.resolve();
                expect(configuracaoIniciada).toBe(true);
                expect(bloqueioIniciado).toBe(true);
                return agendamentoAtual;
            },
        );
        vi.mocked(
            horarioFuncionamentoRepository.listarTodos,
        ).mockImplementation(async () => {
            configuracaoIniciada = true;
            await Promise.resolve();
            throw new Error('schedule unavailable');
        });
        vi.mocked(bloqueioRepository.buscarConflito).mockImplementation(
            async () => {
                bloqueioIniciado = true;
                await Promise.resolve();
                return null;
            },
        );

        await expect(
            agendamentoService.validarDisponibilidade(
                '2026-07-24T13:00:00-03:00',
                30,
                false,
            ),
        ).rejects.toMatchObject({
            statusCode: 409,
            details: { code: 'CONFLITO_HORARIO' },
        });
        expect(configuracaoIniciada).toBe(true);
        expect(bloqueioIniciado).toBe(true);
    });

    it('logs only validation and creation phases when confirmation timing is enabled', async () => {
        vi.stubEnv('CONFIRMATION_TIMING_ENABLED', 'true');
        vi.mocked(agendamentoRepository.criar).mockResolvedValue(
            agendamentoAtual,
        );
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});

        await agendamentoService.criar({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-24T13:00:00-03:00',
        });

        const records = info.mock.calls
            .filter(([event]) => event === 'confirmation_timing')
            .map(([, fields]) => fields as Record<string, unknown>);
        expect(records.map((record) => record.phase)).toEqual(
            expect.arrayContaining([
                'validacao_disponibilidade',
                'criacao_transacao',
                'outbox',
            ]),
        );
        expect(
            records.every(
                (record) =>
                    Object.keys(record).sort().join(',') === 'durationMs,phase',
            ),
        ).toBe(true);
    });

    it('só encaminha a permissão de encaixe para origem PAINEL', async () => {
        vi.mocked(agendamentoRepository.criar).mockResolvedValue(
            agendamentoAtual,
        );

        await agendamentoService.criar({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-24T13:00:00-03:00',
            origem: 'PAINEL',
            permitirEncaixe: true,
        });
        expect(agendamentoRepository.criar).toHaveBeenLastCalledWith(
            expect.any(Object),
            true,
        );

        await agendamentoService.criar({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-24T13:00:00-03:00',
            origem: 'GEMINI',
            permitirEncaixe: true,
        } as never);
        expect(agendamentoRepository.criar).toHaveBeenLastCalledWith(
            expect.any(Object),
        );
    });

    it('aceita permitirEncaixe no registro retroativo do painel', async () => {
        vi.mocked(agendamentoRepository.criar).mockResolvedValue(
            agendamentoAtual,
        );

        await agendamentoService.criar({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-17T10:00:00-03:00',
            origem: 'PAINEL',
            registroRetroativo: true,
            permitirEncaixe: true,
        });

        expect(agendamentoRepository.criar).toHaveBeenLastCalledWith(
            expect.any(Object),
            true,
        );
    });

    it('notifica o scheduler depois de criar um agendamento', async () => {
        const alteracoes: AlteracaoAutoConclusao[] = [];
        const removerObservador = observarAutoConclusao((alteracao) =>
            alteracoes.push(alteracao),
        );
        vi.mocked(agendamentoRepository.criar).mockResolvedValue(
            agendamentoAtual,
        );

        try {
            await agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-24T13:00:00-03:00',
                origem: 'PAINEL',
            });
        } finally {
            removerObservador();
        }

        expect(alteracoes).toEqual([
            {
                tipo: 'agendamento',
                agendamento: {
                    id: agendamentoAtual.id,
                    pacoteClienteId: null,
                    servicoId: agendamentoAtual.servicoId,
                    status: agendamentoAtual.status,
                    concluido: false,
                    dataHoraInicio: agendamentoAtual.dataHoraInicio,
                    dataHoraFim: agendamentoAtual.dataHoraFim,
                    statusPacoteCliente: null,
                },
            },
        ]);
    });

    it('usa almoço configurado para dia específico', async () => {
        mockarDependenciasPadrao({ 5: [720, 780] });
        vi.mocked(agendamentoRepository.criar).mockResolvedValue({
            ...agendamentoAtual,
            dataHoraInicio: new Date('2026-07-24T11:30:00-03:00'),
            dataHoraFim: new Date('2026-07-24T12:00:00-03:00'),
        });

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-24T11:30:00-03:00',
            }),
        ).resolves.toBeDefined();

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-24T12:00:00-03:00',
            }),
        ).rejects.toMatchObject({
            message:
                'Agendamento não pode ocorrer no horário de almoço (12h00 às 13h00).',
            statusCode: 422,
        });
    });

    it('não bloqueia almoço quando dia não possui intervalo configurado', async () => {
        mockarDependenciasPadrao({ 5: null });
        vi.mocked(agendamentoRepository.criar).mockResolvedValue({
            ...agendamentoAtual,
            dataHoraInicio: new Date('2026-07-24T12:00:00-03:00'),
            dataHoraFim: new Date('2026-07-24T12:30:00-03:00'),
        });

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-24T12:00:00-03:00',
            }),
        ).resolves.toBeDefined();
    });

    it('rejeita agendamento com conflito de horário no mesmo barbeiro', async () => {
        vi.mocked(agendamentoRepository.buscarConflito).mockResolvedValue({
            ...agendamentoAtual,
        });

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T10:00:00-03:00',
            }),
        ).rejects.toMatchObject({
            name: 'AppError',
            message: 'Já existe um agendamento nesse horário.',
            statusCode: 409,
        });

        expect(agendamentoRepository.criar).not.toHaveBeenCalled();
    });

    it('aceita horário livre e grava null sem preço', async () => {
        vi.mocked(agendamentoRepository.criar).mockResolvedValue({
            ...agendamentoAtual,
            dataHoraInicio: new Date('2026-07-20T10:00:00-03:00'),
            dataHoraFim: new Date('2026-07-20T10:30:00-03:00'),
        });

        const resultado = await agendamentoService.criar({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-20T10:00:00-03:00',
        });

        expect(agendamentoRepository.criar).toHaveBeenCalledWith({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            origem: OrigemAgendamento.PAINEL,
            precoUnitario: null,
            pacoteClienteId: null,
            dataHoraInicio: new Date('2026-07-20T13:00:00Z'),
            dataHoraFim: new Date('2026-07-20T13:30:00Z'),
            status: StatusAgendamento.AGENDADO,
        });
        expect(resultado).toMatchObject({
            status: StatusAgendamento.AGENDADO,
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
        });
    });

    it('persiste criação do Gemini como WhatsApp IA', async () => {
        vi.mocked(agendamentoRepository.criar).mockResolvedValue(
            agendamentoAtual,
        );

        await agendamentoService.criar({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-20T10:00:00-03:00',
            origem: 'GEMINI',
        });

        expect(agendamentoRepository.criar).toHaveBeenCalledWith(
            expect.objectContaining({
                origem: OrigemAgendamento.WHATSAPP_IA,
            }),
        );
    });

    it('grava snapshot do preço vigente na criação pelo painel', async () => {
        const servicoComPreco = {
            ...servicoBase,
            preco: new Prisma.Decimal('42.50'),
        };
        vi.mocked(servicoRepository.buscarPorId).mockResolvedValue(
            servicoComPreco as never,
        );
        vi.mocked(agendamentoRepository.criar).mockResolvedValue(
            agendamentoAtual,
        );

        await agendamentoService.criar({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-20T10:00:00-03:00',
            origem: 'PAINEL',
        });

        expect(agendamentoRepository.criar).toHaveBeenCalledWith(
            expect.objectContaining({ precoUnitario: servicoComPreco.preco }),
        );
    });

    it('permite agendamento manual além do horizonte do Gemini', async () => {
        vi.mocked(agendamentoRepository.criar).mockResolvedValue({
            ...agendamentoAtual,
            dataHoraInicio: new Date('2026-08-21T13:00:00Z'),
            dataHoraFim: new Date('2026-08-21T13:30:00Z'),
        });

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-08-21T10:00:00-03:00',
                origem: 'PAINEL',
            }),
        ).resolves.toMatchObject({
            dataHoraInicio: new Date('2026-08-21T13:00:00Z'),
        });

        expect(agendamentoRepository.criar).toHaveBeenCalledOnce();
    });

    it('mantém criação persistida quando enfileiramento falha', async () => {
        vi.mocked(agendamentoRepository.criar).mockResolvedValue(
            agendamentoAtual,
        );
        vi.mocked(enfileirarSincronizacao).mockRejectedValueOnce(
            new Error('outbox unavailable'),
        );

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T10:00:00-03:00',
            }),
        ).resolves.toEqual(agendamentoAtual);
    });

    it('aceita criação retroativa no passado quando horário está livre', async () => {
        vi.mocked(agendamentoRepository.criar).mockResolvedValue({
            ...agendamentoAtual,
            dataHoraInicio: new Date('2026-07-20T09:00:00-03:00'),
            dataHoraFim: new Date('2026-07-20T09:30:00-03:00'),
        });

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T09:00:00-03:00',
                registroRetroativo: true,
            }),
        ).resolves.toBeDefined();

        expect(agendamentoRepository.criar).toHaveBeenCalled();
        expect(agendamentoRepository.criar).toHaveBeenCalledWith(
            expect.objectContaining({ status: StatusAgendamento.AGENDADO }),
        );
        expect(
            agendamentoRepository.criarEConcluirRetroativoComPacote,
        ).not.toHaveBeenCalled();
    });

    it.each([
        ['dentro do limite', '2026-04-22T10:00:00-03:00'],
        ['no limite', '2026-04-21T10:00:00-03:00'],
    ])('aceita retroativo %s', async (_caso, dataHoraInicio) => {
        vi.stubEnv('RETROATIVO_MAX_DIAS', '90');
        vi.mocked(agendamentoRepository.criar).mockResolvedValue(
            agendamentoAtual,
        );

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio,
                registroRetroativo: true,
            }),
        ).resolves.toBeDefined();
    });

    it('rejeita retroativo acima do limite configurado', async () => {
        vi.stubEnv('RETROATIVO_MAX_DIAS', '90');

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-04-20T10:00:00-03:00',
                registroRetroativo: true,
            }),
        ).rejects.toMatchObject({
            statusCode: 422,
            details: {
                code: 'RETROATIVO_FORA_DO_LIMITE',
                limiteDias: 90,
            },
        });
        expect(agendamentoRepository.criar).not.toHaveBeenCalled();
    });

    it('rejeita a flag retroativa em runtime quando origem é Gemini', async () => {
        const dadosInvalidos = {
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-20T10:00:00-03:00',
            origem: 'GEMINI',
            registroRetroativo: false,
        };

        await expect(
            agendamentoService.criar(dadosInvalidos as never),
        ).rejects.toMatchObject({
            statusCode: 403,
            details: { code: 'REGISTRO_RETROATIVO_SOMENTE_PAINEL' },
        });
        expect(clienteRepository.buscarPorId).not.toHaveBeenCalled();
    });

    it('rejeita venda de pacote do catálogo com registro retroativo', async () => {
        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                pacoteId: 'pacote-1',
                dataHoraInicio: '2026-07-20T10:00:00-03:00',
                registroRetroativo: true,
            }),
        ).rejects.toMatchObject({
            statusCode: 422,
            details: { code: 'RETROATIVO_NAO_PERMITE_VENDA_PACOTE' },
        });
        expect(servicoRepository.buscarPorId).not.toHaveBeenCalled();
    });

    it('rejeita criação quando horário colide com bloqueio', async () => {
        vi.mocked(bloqueioRepository.buscarConflito).mockResolvedValue({
            id: 'bloqueio-1',
            dataHoraInicio: new Date('2026-07-20T10:00:00-03:00'),
            dataHoraFim: new Date('2026-07-20T11:00:00-03:00'),
            motivo: 'Consulta médica',
            escopo: 'TODOS',
            recorrencia: 'PONTUAL',
            diaSemana: null,
            horaInicioMinutos: null,
            horaFimMinutos: null,
            createdAt: new Date('2026-07-19T00:00:00Z'),
        });

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T10:30:00-03:00',
            }),
        ).rejects.toMatchObject({
            statusCode: 409,
            message: 'Horário bloqueado pelo barbeiro: Consulta médica.',
        });

        expect(agendamentoRepository.criar).not.toHaveBeenCalled();
    });

    it('rejeita agendamento antes das 9h', async () => {
        vi.setSystemTime(new Date('2026-07-20T10:00:00Z'));

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T08:30:00-03:00',
            }),
        ).rejects.toMatchObject({
            name: 'AppError',
            message:
                'Agendamento deve estar dentro do horário de funcionamento: segunda a sexta, das 9h às 20h, e sábado, das 8h às 17h (horário de Brasília).',
            statusCode: 422,
        });
    });

    it('rejeita agendamento depois das 20h', async () => {
        vi.mocked(servicoRepository.buscarPorId).mockResolvedValue({
            ...servicoBase,
            duracaoMinutos: 30,
        });

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T20:15:00-03:00',
            }),
        ).rejects.toMatchObject({
            name: 'AppError',
            message:
                'Agendamento deve estar dentro do horário de funcionamento: segunda a sexta, das 9h às 20h, e sábado, das 8h às 17h (horário de Brasília).',
            statusCode: 422,
        });
    });

    it('rejeita agendamento em domingo', async () => {
        vi.setSystemTime(new Date('2026-07-18T12:00:00Z'));

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-19T10:00:00-03:00',
            }),
        ).rejects.toMatchObject({
            name: 'AppError',
            message:
                'Barbearia funciona de segunda a sexta, das 9h às 20h, e sábado, das 8h às 17h (horário de Brasília).',
            statusCode: 422,
        });
    });

    it('aceita agendamento até 20h em dia útil', async () => {
        vi.mocked(servicoRepository.buscarPorId).mockResolvedValue({
            ...servicoBase,
            duracaoMinutos: 30,
        });
        vi.mocked(agendamentoRepository.criar).mockResolvedValue(
            agendamentoAtual,
        );

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T19:30:00-03:00',
            }),
        ).resolves.toBeDefined();
    });

    it('aceita quinta-feira às 19h30 para serviço elegível', async () => {
        const servicoElegivel = {
            ...servicoBase,
            duracaoMinutos: 60,
            permiteExtensaoFechamento: true,
            ehAdicional: false,
            aceitaAdicional: false,
        };
        vi.mocked(servicoRepository.buscarPorId).mockResolvedValue(
            servicoElegivel,
        );
        vi.mocked(agendamentoRepository.criar).mockResolvedValue(
            agendamentoAtual,
        );

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-23T19:30:00-03:00',
            }),
        ).resolves.toBeDefined();
    });

    it('aceita sexta-feira às 19h30 para serviço elegível', async () => {
        const servicoElegivel = {
            ...servicoBase,
            duracaoMinutos: 60,
            permiteExtensaoFechamento: true,
            ehAdicional: false,
            aceitaAdicional: false,
        };
        vi.mocked(servicoRepository.buscarPorId).mockResolvedValue(
            servicoElegivel,
        );
        vi.mocked(agendamentoRepository.criar).mockResolvedValue(
            agendamentoAtual,
        );

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-24T19:30:00-03:00',
            }),
        ).resolves.toBeDefined();
    });

    it('rejeita quinta-feira às 19h30 para serviço não elegível', async () => {
        vi.mocked(servicoRepository.buscarPorId).mockResolvedValue({
            ...servicoBase,
            duracaoMinutos: 60,
            permiteExtensaoFechamento: false,
            ehAdicional: false,
            aceitaAdicional: false,
        });

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-23T19:30:00-03:00',
            }),
        ).rejects.toMatchObject({ statusCode: 422 });
    });

    it('rejeita sexta-feira às 19h30 quando serviço elegível termina após extensão', async () => {
        vi.mocked(servicoRepository.buscarPorId).mockResolvedValue({
            ...servicoBase,
            duracaoMinutos: 90,
            permiteExtensaoFechamento: true,
            ehAdicional: false,
            aceitaAdicional: false,
        });

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-24T19:30:00-03:00',
            }),
        ).rejects.toMatchObject({ statusCode: 422 });
    });

    it('rejeita sábado após 17h mesmo para serviço elegível', async () => {
        vi.mocked(servicoRepository.buscarPorId).mockResolvedValue({
            ...servicoBase,
            duracaoMinutos: 60,
            permiteExtensaoFechamento: true,
            ehAdicional: false,
            aceitaAdicional: false,
        });

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-25T16:30:00-03:00',
            }),
        ).rejects.toMatchObject({ statusCode: 422 });
    });

    it('rejeita agendamento com antecedência menor que o mínimo permitido', async () => {
        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T09:30:00-03:00',
            }),
        ).rejects.toMatchObject({
            name: 'AppError',
            message:
                'Agendamento deve ser feito com no mínimo 1 hora de antecedência.',
            statusCode: 422,
        });
    });

    it('aceita agendamento com antecedência exatamente no limite mínimo', async () => {
        vi.mocked(agendamentoRepository.criar).mockResolvedValue({
            ...agendamentoAtual,
            dataHoraInicio: new Date('2026-07-20T10:00:00-03:00'),
            dataHoraFim: new Date('2026-07-20T10:30:00-03:00'),
            status: StatusAgendamento.AGENDADO,
        });

        const resultado = await agendamentoService.criar({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-20T10:00:00-03:00',
        });

        expect(resultado.status).toBe(StatusAgendamento.AGENDADO);
        expect(agendamentoRepository.criar).toHaveBeenCalledTimes(1);
    });

    it('com mínimo configurado em 15, rejeita antecedência de 14 minutos e 59 segundos', async () => {
        vi.stubEnv('MIN_ANTECEDENCIA_MINUTOS', '15');

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T09:14:59-03:00',
            }),
        ).rejects.toMatchObject({
            message:
                'Agendamento deve ser feito com no mínimo 15 minutos de antecedência.',
            statusCode: 422,
        });
    });

    it('com mínimo configurado em 15, aceita antecedência exata de 15 minutos', async () => {
        vi.stubEnv('MIN_ANTECEDENCIA_MINUTOS', '15');
        vi.mocked(agendamentoRepository.criar).mockResolvedValue({
            ...agendamentoAtual,
            dataHoraInicio: new Date('2026-07-20T09:15:00-03:00'),
            dataHoraFim: new Date('2026-07-20T09:45:00-03:00'),
        });

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T09:15:00-03:00',
            }),
        ).resolves.toMatchObject({
            dataHoraInicio: new Date('2026-07-20T09:15:00-03:00'),
        });
    });

    it('usa override de antecedência apenas quando fornecido internamente', async () => {
        const data = {
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-20T09:50:00-03:00',
        };
        vi.mocked(agendamentoRepository.criar).mockResolvedValue({
            ...agendamentoAtual,
            dataHoraInicio: new Date('2026-07-20T09:50:00-03:00'),
            dataHoraFim: new Date('2026-07-20T10:20:00-03:00'),
        });

        await expect(agendamentoService.criar(data)).rejects.toMatchObject({
            statusCode: 422,
        });
        await expect(
            agendamentoService.criar(data, { minAntecedenciaMinutos: 50 }),
        ).resolves.toMatchObject({
            dataHoraInicio: new Date('2026-07-20T09:50:00-03:00'),
        });
    });

    it.each([
        [60, '1 hora'],
        [120, '2 horas'],
        [15, '15 minutos'],
        [1, '1 minuto'],
    ])('formata antecedência %i como %s', (minutos, esperado) => {
        expect(agendamentoService.formatarAntecedenciaMinima(minutos)).toBe(
            esperado,
        );
    });

    it('rejeita agendamento que começa exatamente às 11:30', async () => {
        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T11:30:00-03:00',
            }),
        ).rejects.toMatchObject({
            name: 'AppError',
            message:
                'Agendamento não pode ocorrer no horário de almoço (11h30 às 12h00).',
            statusCode: 422,
        });
    });

    it('rejeita agendamento que começa às 11:00 com duração de 60 minutos', async () => {
        vi.mocked(servicoRepository.buscarPorId).mockResolvedValue({
            ...servicoBase,
            duracaoMinutos: 60,
        });

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T11:00:00-03:00',
            }),
        ).rejects.toMatchObject({
            name: 'AppError',
            message:
                'Agendamento não pode ocorrer no horário de almoço (11h30 às 12h00).',
            statusCode: 422,
        });
    });

    it('rejeita agendamento que começa às 11:45', async () => {
        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T11:45:00-03:00',
            }),
        ).rejects.toMatchObject({
            name: 'AppError',
            message:
                'Agendamento não pode ocorrer no horário de almoço (11h30 às 12h00).',
            statusCode: 422,
        });
    });

    it('aceita agendamento que termina exatamente às 11:30', async () => {
        vi.mocked(agendamentoRepository.criar).mockResolvedValue({
            ...agendamentoAtual,
            dataHoraInicio: new Date('2026-07-20T11:00:00-03:00'),
            dataHoraFim: new Date('2026-07-20T11:30:00-03:00'),
        });

        const resultado = await agendamentoService.criar({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-20T11:00:00-03:00',
        });

        expect(resultado.status).toBe(StatusAgendamento.AGENDADO);
        expect(agendamentoRepository.criar).toHaveBeenCalledTimes(1);
    });

    it('aceita agendamento que começa exatamente às 12:00', async () => {
        vi.mocked(agendamentoRepository.criar).mockResolvedValue({
            ...agendamentoAtual,
            dataHoraInicio: new Date('2026-07-20T12:00:00-03:00'),
            dataHoraFim: new Date('2026-07-20T12:30:00-03:00'),
        });

        const resultado = await agendamentoService.criar({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-20T12:00:00-03:00',
        });

        expect(resultado.status).toBe(StatusAgendamento.AGENDADO);
        expect(agendamentoRepository.criar).toHaveBeenCalledTimes(1);
    });

    it('aceita agendamento normal fora da janela de almoço', async () => {
        vi.mocked(agendamentoRepository.criar).mockResolvedValue({
            ...agendamentoAtual,
            dataHoraInicio: new Date('2026-07-20T12:30:00-03:00'),
            dataHoraFim: new Date('2026-07-20T13:00:00-03:00'),
        });

        const resultado = await agendamentoService.criar({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-20T12:30:00-03:00',
        });

        expect(resultado.status).toBe(StatusAgendamento.AGENDADO);
        expect(agendamentoRepository.criar).toHaveBeenCalledTimes(1);
    });

    it('retorna todos os motivos brandos e permite override no painel', async () => {
        vi.mocked(bloqueioRepository.buscarConflito).mockResolvedValue({
            id: 'bloqueio-1',
            dataHoraInicio: new Date('2026-07-17T08:00:00-03:00'),
            dataHoraFim: new Date('2026-07-17T09:00:00-03:00'),
            motivo: 'Compromisso',
            escopo: 'TODOS',
            recorrencia: 'PONTUAL',
            diaSemana: null,
            horaInicioMinutos: null,
            horaFimMinutos: null,
            createdAt: new Date('2026-07-19T00:00:00Z'),
        });
        vi.mocked(agendamentoRepository.criar).mockResolvedValue(
            agendamentoAtual,
        );

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-17T08:30:00-03:00',
                registroRetroativo: true,
            }),
        ).rejects.toMatchObject({
            statusCode: 422,
            details: {
                code: 'FORA_DO_EXPEDIENTE',
                motivos: ['fora_funcionamento', 'bloqueio_total'],
            },
        });

        await agendamentoService.criar({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-17T08:30:00-03:00',
            registroRetroativo: true,
            permitirForaDoExpediente: true,
        });

        expect(agendamentoRepository.criar).toHaveBeenCalledTimes(1);
    });

    it('retorna almoço como motivo brando e aceita override', async () => {
        vi.mocked(agendamentoRepository.criar).mockResolvedValue(
            agendamentoAtual,
        );

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T11:30:00-03:00',
            }),
        ).rejects.toMatchObject({
            statusCode: 422,
            details: {
                code: 'FORA_DO_EXPEDIENTE',
                motivos: ['almoco'],
            },
        });

        await agendamentoService.criar({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-20T11:30:00-03:00',
            permitirForaDoExpediente: true,
        });

        expect(agendamentoRepository.criar).toHaveBeenCalledTimes(1);
    });

    it('retorna dia fechado como motivo brando e aceita override', async () => {
        vi.mocked(agendamentoRepository.criar).mockResolvedValue(
            agendamentoAtual,
        );

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-26T10:00:00-03:00',
            }),
        ).rejects.toMatchObject({
            statusCode: 422,
            details: {
                code: 'FORA_DO_EXPEDIENTE',
                motivos: ['dia_fechado'],
            },
        });

        await agendamentoService.criar({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-26T10:00:00-03:00',
            permitirForaDoExpediente: true,
        });

        expect(agendamentoRepository.criar).toHaveBeenCalledTimes(1);
    });

    it('permite override de bloqueio total, mas ignora bloqueio SO_PAINEL', async () => {
        vi.mocked(bloqueioRepository.buscarConflito).mockResolvedValue({
            id: 'bloqueio-1',
            dataHoraInicio: new Date('2026-07-20T10:00:00-03:00'),
            dataHoraFim: new Date('2026-07-20T11:00:00-03:00'),
            motivo: 'Compromisso',
            escopo: 'TODOS',
            recorrencia: 'PONTUAL',
            diaSemana: null,
            horaInicioMinutos: null,
            horaFimMinutos: null,
            createdAt: new Date('2026-07-19T00:00:00Z'),
        });
        vi.mocked(agendamentoRepository.criar).mockResolvedValue(
            agendamentoAtual,
        );

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T10:00:00-03:00',
            }),
        ).rejects.toMatchObject({
            statusCode: 409,
            details: {
                code: 'FORA_DO_EXPEDIENTE',
                motivos: ['bloqueio_total'],
            },
        });

        await agendamentoService.criar({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-20T10:00:00-03:00',
            permitirForaDoExpediente: true,
        });

        vi.mocked(bloqueioRepository.buscarConflito).mockResolvedValue({
            id: 'bloqueio-painel',
            dataHoraInicio: new Date('2026-07-20T10:00:00-03:00'),
            dataHoraFim: new Date('2026-07-20T11:00:00-03:00'),
            motivo: 'Pausa interna',
            escopo: 'SO_PAINEL',
            recorrencia: 'PONTUAL',
            diaSemana: null,
            horaInicioMinutos: null,
            horaFimMinutos: null,
            createdAt: new Date('2026-07-19T00:00:00Z'),
        });
        await agendamentoService.criar({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-20T10:00:00-03:00',
        });

        expect(bloqueioRepository.buscarConflito).toHaveBeenLastCalledWith(
            expect.any(Date),
            expect.any(Date),
            'PAINEL',
        );
        expect(agendamentoRepository.criar).toHaveBeenCalledTimes(2);
    });

    it('mantém conflito duro mesmo com override e rejeita cruzamento de dia', async () => {
        vi.mocked(agendamentoRepository.buscarConflito).mockResolvedValue({
            ...agendamentoAtual,
        });

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T08:30:00-03:00',
                registroRetroativo: true,
                permitirForaDoExpediente: true,
            }),
        ).rejects.toMatchObject({
            statusCode: 409,
            message: 'Já existe um agendamento nesse horário.',
        });

        vi.mocked(agendamentoRepository.buscarConflito).mockResolvedValue(null);
        vi.mocked(servicoRepository.buscarPorId).mockResolvedValue({
            ...servicoBase,
            duracaoMinutos: 60,
        });

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T23:30:00-03:00',
                permitirForaDoExpediente: true,
            }),
        ).rejects.toMatchObject({
            statusCode: 422,
            message:
                'Agendamento deve começar e terminar no mesmo dia (horário de Brasília).',
        });
    });

    it('ignora override quando origem é Gemini', async () => {
        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-21T08:30:00-03:00',
                origem: 'GEMINI',
                permitirForaDoExpediente: true,
            }),
        ).rejects.toMatchObject({
            statusCode: 422,
            details: {
                code: 'FORA_DO_EXPEDIENTE',
                motivos: ['fora_funcionamento'],
            },
        });
        expect(agendamentoRepository.criar).not.toHaveBeenCalled();
    });

    it('Gemini continua bloqueado por SO_PAINEL mesmo com override', async () => {
        vi.mocked(bloqueioRepository.buscarConflito).mockResolvedValue({
            id: 'bloqueio-painel',
            dataHoraInicio: new Date('2026-07-21T10:00:00-03:00'),
            dataHoraFim: new Date('2026-07-21T11:00:00-03:00'),
            motivo: 'Pausa interna',
            escopo: 'SO_PAINEL',
            recorrencia: 'PONTUAL',
            diaSemana: null,
            horaInicioMinutos: null,
            horaFimMinutos: null,
            createdAt: new Date('2026-07-19T00:00:00Z'),
        });

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-21T10:00:00-03:00',
                origem: 'GEMINI',
                permitirForaDoExpediente: true,
            }),
        ).rejects.toMatchObject({
            statusCode: 409,
            details: {
                code: 'FORA_DO_EXPEDIENTE',
                motivos: ['bloqueio_so_painel'],
            },
        });
        expect(agendamentoRepository.criar).not.toHaveBeenCalled();
    });
});

describe('agendamento.service.cancelar', () => {
    it('marca conclusão automática como estornável com flag desligada', () => {
        vi.stubEnv('AUTO_CONCLUSAO_ENABLED', 'false');
        vi.stubEnv('AUTO_CONCLUSAO_A_PARTIR_DE', '');
        const agora = new Date();

        expect(
            agendamentoService.obterEstadoConclusao(
                {
                    ...agendamentoAtual,
                    pacoteClienteId: 'pacote-cliente-1',
                    concluido: true,
                    concluidoEm: new Date(agora.getTime() - 60 * 60 * 1000),
                    concluidoPor: OrigemConclusaoAgendamento.AUTOMATICO,
                },
                agora,
            ),
        ).toMatchObject({ estornavel: true });
    });

    it('altera status para CANCELADO sem deletar registro', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
        });
        vi.mocked(agendamentoRepository.cancelar).mockResolvedValue({
            ...agendamentoAtual,
            status: StatusAgendamento.CANCELADO,
        });

        const resultado = await agendamentoService.cancelar('agendamento-1');

        expect(agendamentoRepository.cancelar).toHaveBeenCalledWith(
            'agendamento-1',
        );
        expect(resultado.status).toBe(StatusAgendamento.CANCELADO);
        expect(resultado.id).toBe('agendamento-1');
    });

    it.each([
        ['por booleano', { concluido: true }],
        ['por status', { status: StatusAgendamento.CONCLUIDO }],
    ])('rejeita cancelamento concluído %s', async (_descricao, dados) => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            ...dados,
        });

        await expect(
            agendamentoService.cancelar('agendamento-1'),
        ).rejects.toMatchObject({
            message: 'Agendamento concluído não pode ser cancelado.',
            statusCode: 409,
        });
        expect(agendamentoRepository.cancelar).not.toHaveBeenCalled();
    });

    it('estorna conclusão automática dentro da janela', async () => {
        vi.stubEnv('AUTO_CONCLUSAO_ENABLED', 'false');
        vi.stubEnv('AUTO_CONCLUSAO_A_PARTIR_DE', '');
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-1',
            concluido: true,
            concluidoEm: new Date('2026-07-20T11:00:00Z'),
            concluidoPor: OrigemConclusaoAgendamento.AUTOMATICO,
        });
        vi.mocked(
            agendamentoRepository.estornarConclusaoAutomatica,
        ).mockResolvedValue({
            ...agendamentoAtual,
            status: StatusAgendamento.CANCELADO,
            concluido: false,
        });

        await agendamentoService.cancelar('agendamento-1');

        expect(
            agendamentoRepository.estornarConclusaoAutomatica,
        ).toHaveBeenCalledWith('agendamento-1', expect.any(Date), 48);
        expect(agendamentoRepository.cancelar).not.toHaveBeenCalled();
    });

    it.each([
        ['manual', OrigemConclusaoAgendamento.MANUAL, '2026-07-20T11:00:00Z'],
        [
            'fora da janela',
            OrigemConclusaoAgendamento.AUTOMATICO,
            '2026-07-18T11:59:59Z',
        ],
    ] as const)(
        'mantém bloqueio para conclusão %s',
        async (_label, concluidoPor, concluidoEm) => {
            vi.stubEnv('AUTO_CONCLUSAO_ENABLED', 'false');
            vi.stubEnv('AUTO_CONCLUSAO_A_PARTIR_DE', '');
            vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
                ...agendamentoAtual,
                pacoteClienteId: 'pacote-cliente-1',
                concluido: true,
                concluidoPor,
                concluidoEm: new Date(concluidoEm),
            });

            await expect(
                agendamentoService.cancelar('agendamento-1'),
            ).rejects.toMatchObject({
                message: 'Agendamento concluído não pode ser cancelado.',
                statusCode: 409,
            });
            expect(
                agendamentoRepository.estornarConclusaoAutomatica,
            ).not.toHaveBeenCalled();
        },
    );

    it('repassa bloqueio quando cliente já tem outro pacote ativo', async () => {
        vi.stubEnv('AUTO_CONCLUSAO_ENABLED', 'false');
        vi.stubEnv('AUTO_CONCLUSAO_A_PARTIR_DE', '');
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-1',
            concluido: true,
            concluidoPor: OrigemConclusaoAgendamento.AUTOMATICO,
            concluidoEm: new Date('2026-07-20T11:00:00Z'),
        });
        vi.mocked(
            agendamentoRepository.estornarConclusaoAutomatica,
        ).mockRejectedValue(
            new AppError(
                'Não é possível estornar: cliente já possui outro pacote ativo.',
                409,
            ),
        );

        await expect(
            agendamentoService.cancelar('agendamento-1'),
        ).rejects.toThrow('cliente já possui outro pacote ativo');
    });
});

describe('agendamento.service.atualizar', () => {
    it('ativa, desativa e preserva encaixe segundo as alterações da edição', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
        } as never);

        vi.mocked(
            agendamentoRepository.prepararEncaixeDaAtualizacaoNaTransacao,
        ).mockResolvedValueOnce(true);
        await agendamentoService.atualizar('agendamento-1', {
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-20T10:00:00-03:00',
            status: StatusAgendamento.AGENDADO,
            origem: 'PAINEL',
            permitirEncaixe: true,
        });
        expect(agendamentoRepository.atualizar).toHaveBeenLastCalledWith(
            'agendamento-1',
            expect.objectContaining({ encaixe: true }),
        );

        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            encaixe: true,
        } as never);
        vi.mocked(
            agendamentoRepository.prepararEncaixeDaAtualizacaoNaTransacao,
        ).mockResolvedValueOnce(false);
        await agendamentoService.atualizar('agendamento-1', {
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-20T11:00:00-03:00',
            status: StatusAgendamento.AGENDADO,
            origem: 'PAINEL',
            permitirEncaixe: true,
        });
        expect(agendamentoRepository.atualizar).toHaveBeenLastCalledWith(
            'agendamento-1',
            expect.objectContaining({ encaixe: false }),
        );

        vi.mocked(
            agendamentoRepository.prepararEncaixeDaAtualizacaoNaTransacao,
        ).mockResolvedValueOnce(true);
        await agendamentoService.atualizar('agendamento-1', {
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-20T09:00:00-03:00',
            status: StatusAgendamento.AGENDADO,
            origem: 'PAINEL',
        });
        expect(
            agendamentoRepository.prepararEncaixeDaAtualizacaoNaTransacao,
        ).toHaveBeenLastCalledWith(
            transacaoMock,
            'agendamento-1',
            expect.any(Object),
            { recalcular: false, permitirEncaixe: false },
        );
        expect(agendamentoRepository.atualizar).toHaveBeenLastCalledWith(
            'agendamento-1',
            expect.objectContaining({ encaixe: true }),
        );
    });

    it.each(['PAINEL', 'GEMINI'] as const)(
        'não altera origem persistida quando origem de validação é %s',
        async (origem) => {
            vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
                ...agendamentoAtual,
            });
            vi.mocked(agendamentoRepository.atualizar).mockResolvedValue({
                ...agendamentoAtual,
            });

            await agendamentoService.atualizar('agendamento-1', {
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T09:00:00-03:00',
                status: StatusAgendamento.AGENDADO,
                origem,
            });

            expect(agendamentoRepository.atualizar).toHaveBeenCalledOnce();
            expect(pacoteClienteRepository.transacionar).toHaveBeenCalledOnce();
            expect(
                vi.mocked(agendamentoRepository.atualizar).mock.calls[0]?.[1],
            ).not.toHaveProperty('origem');
        },
    );

    it('aceita trocar serviço de um atendimento passado e recalcula fim e preço', async () => {
        vi.setSystemTime(new Date('2026-07-20T14:32:00Z'));
        const servicoAnterior = {
            ...servicoBase,
            duracaoMinutos: 60,
            preco: new Prisma.Decimal('80.00'),
        };
        const novoServico = {
            ...servicoBase,
            id: 'servico-2',
            duracaoMinutos: 30,
            preco: new Prisma.Decimal('45.00'),
        };
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            dataHoraInicio: new Date('2026-07-20T11:00:00-03:00'),
            dataHoraFim: new Date('2026-07-20T12:00:00-03:00'),
            servicoId: servicoAnterior.id,
            servico: servicoAnterior,
        } as never);
        vi.mocked(servicoRepository.buscarPorId).mockResolvedValue(
            novoServico as never,
        );

        await agendamentoService.atualizar('agendamento-1', {
            clienteId: clienteBase.id,
            servicoId: novoServico.id,
            dataHoraInicio: '2026-07-20T11:00:00-03:00',
            status: StatusAgendamento.AGENDADO,
            origem: 'PAINEL',
        });

        expect(agendamentoRepository.atualizar).toHaveBeenCalledWith(
            'agendamento-1',
            expect.objectContaining({
                dataHoraFim: new Date('2026-07-20T11:30:00-03:00'),
                precoUnitario: novoServico.preco,
            }),
        );
    });

    it('permite adiantar horário futuro do painel sem antecedência mínima', async () => {
        vi.setSystemTime(new Date('2026-07-20T14:32:00Z'));
        mockarDependenciasPadrao({ 1: null });
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            dataHoraInicio: new Date('2026-07-20T12:00:00-03:00'),
            dataHoraFim: new Date('2026-07-20T12:30:00-03:00'),
        });

        await expect(
            agendamentoService.atualizar('agendamento-1', {
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T11:35:00-03:00',
                status: StatusAgendamento.AGENDADO,
                origem: 'PAINEL',
            }),
        ).resolves.toBeDefined();
        expect(agendamentoRepository.atualizar).toHaveBeenCalledWith(
            'agendamento-1',
            expect.objectContaining({
                dataHoraInicio: new Date('2026-07-20T11:35:00-03:00'),
            }),
        );
    });

    it('continua rejeitando edição do painel quando o novo início não é futuro', async () => {
        vi.setSystemTime(new Date('2026-07-20T14:32:00Z'));
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            dataHoraInicio: new Date('2026-07-20T12:00:00-03:00'),
        });

        await expect(
            agendamentoService.atualizar('agendamento-1', {
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T11:32:00-03:00',
                status: StatusAgendamento.AGENDADO,
                origem: 'PAINEL',
            }),
        ).rejects.toMatchObject({
            message: 'Agendamento não pode ser feito no passado.',
            statusCode: 422,
        });
    });

    it('rejeita aumento de duração do painel que colide com próximo agendamento', async () => {
        vi.setSystemTime(new Date('2026-07-20T14:32:00Z'));
        const servicoMaior = {
            ...servicoBase,
            id: 'servico-2',
            duracaoMinutos: 90,
        };
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            dataHoraInicio: new Date('2026-07-20T11:00:00-03:00'),
            dataHoraFim: new Date('2026-07-20T11:30:00-03:00'),
        });
        vi.mocked(servicoRepository.buscarPorId).mockResolvedValue(
            servicoMaior as never,
        );
        vi.mocked(agendamentoRepository.buscarConflito).mockResolvedValue({
            ...agendamentoAtual,
            id: 'proximo-agendamento',
            clienteId: 'outro-cliente',
            dataHoraInicio: new Date('2026-07-20T12:00:00-03:00'),
            dataHoraFim: new Date('2026-07-20T12:30:00-03:00'),
        } as never);

        await expect(
            agendamentoService.atualizar('agendamento-1', {
                clienteId: clienteBase.id,
                servicoId: servicoMaior.id,
                dataHoraInicio: '2026-07-20T11:00:00-03:00',
                status: StatusAgendamento.AGENDADO,
                origem: 'PAINEL',
            }),
        ).rejects.toMatchObject({
            message: 'Já existe um agendamento nesse horário.',
            statusCode: 409,
        });
        expect(agendamentoRepository.buscarConflito).toHaveBeenCalledWith(
            expect.objectContaining({
                dataHoraFim: new Date('2026-07-20T12:30:00-03:00'),
                ignorarAgendamentoId: 'agendamento-1',
            }),
        );
    });

    it.each([
        {
            caso: 'fora do expediente',
            dataHoraInicio: '2026-07-20T21:00:00-03:00',
            bloqueio: null,
            mensagem:
                'Agendamento deve estar dentro do horário de funcionamento:',
        },
        {
            caso: 'em bloqueio',
            dataHoraInicio: '2026-07-20T10:00:00-03:00',
            bloqueio: { motivo: 'Manutenção', escopo: 'TOTAL' },
            mensagem: 'Horário bloqueado pelo barbeiro: Manutenção.',
        },
    ])(
        'mantém validação de disponibilidade com início inalterado $caso',
        async ({ dataHoraInicio, bloqueio, mensagem }) => {
            vi.setSystemTime(new Date('2026-07-20T14:32:00Z'));
            const inicio = new Date(dataHoraInicio);
            const novoServico = {
                ...servicoBase,
                id: 'servico-2',
            };
            vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
                ...agendamentoAtual,
                dataHoraInicio: inicio,
                dataHoraFim: new Date(inicio.getTime() + 30 * 60 * 1000),
            });
            vi.mocked(servicoRepository.buscarPorId).mockResolvedValue(
                novoServico as never,
            );
            vi.mocked(bloqueioRepository.buscarConflito).mockResolvedValue(
                bloqueio as never,
            );

            await expect(
                agendamentoService.atualizar('agendamento-1', {
                    clienteId: clienteBase.id,
                    servicoId: novoServico.id,
                    dataHoraInicio,
                    status: StatusAgendamento.AGENDADO,
                    origem: 'PAINEL',
                }),
            ).rejects.toMatchObject({
                message: expect.stringContaining(mensagem),
            });
        },
    );

    it.each([
        {
            caso: 'horário passado',
            inicio: '2026-07-20T11:31:00-03:00',
            minimo: '15',
            mensagem: 'Agendamento não pode ser feito no passado.',
        },
        {
            caso: 'menos de 15 minutos',
            inicio: '2026-07-20T11:46:59-03:00',
            minimo: '15',
            mensagem:
                'Agendamento deve ser feito com no mínimo 15 minutos de antecedência.',
        },
    ])(
        'Gemini mantém validação de antecedência para $caso',
        async ({ inicio, minimo, mensagem }) => {
            vi.setSystemTime(new Date('2026-07-20T14:32:00Z'));
            vi.stubEnv('MIN_ANTECEDENCIA_MINUTOS', minimo);
            vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
                ...agendamentoAtual,
                dataHoraInicio: new Date('2026-07-20T12:00:00-03:00'),
            });

            await expect(
                agendamentoService.atualizar('agendamento-1', {
                    clienteId: clienteBase.id,
                    servicoId: servicoBase.id,
                    dataHoraInicio: inicio,
                    status: StatusAgendamento.AGENDADO,
                    origem: 'GEMINI',
                }),
            ).rejects.toMatchObject({ message: mensagem, statusCode: 422 });
        },
    );

    it('preserva snapshot existente ao remarcar serviço sem trocar', async () => {
        const snapshotExistente = new Prisma.Decimal('35.00');
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            precoUnitario: snapshotExistente,
        } as never);
        vi.mocked(servicoRepository.buscarPorId).mockResolvedValue({
            ...servicoBase,
            preco: new Prisma.Decimal('50.00'),
        } as never);
        vi.mocked(agendamentoRepository.atualizar).mockResolvedValue({
            ...agendamentoAtual,
            precoUnitario: snapshotExistente,
        } as never);

        await agendamentoService.atualizar('agendamento-1', {
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-20T11:00:00-03:00',
            status: StatusAgendamento.AGENDADO,
        });

        expect(agendamentoRepository.atualizar).toHaveBeenCalledWith(
            'agendamento-1',
            expect.not.objectContaining({ precoUnitario: expect.anything() }),
        );
    });

    it('recalcula snapshot quando serviço do agendamento muda', async () => {
        const novoServico = {
            ...servicoBase,
            id: 'servico-2',
            preco: new Prisma.Decimal('60.00'),
        };
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            precoUnitario: new Prisma.Decimal('35.00'),
        } as never);
        vi.mocked(servicoRepository.buscarPorId).mockResolvedValue(
            novoServico as never,
        );
        vi.mocked(agendamentoRepository.atualizar).mockResolvedValue({
            ...agendamentoAtual,
            servicoId: novoServico.id,
            precoUnitario: novoServico.preco,
        } as never);

        await agendamentoService.atualizar('agendamento-1', {
            clienteId: clienteBase.id,
            servicoId: novoServico.id,
            dataHoraInicio: '2026-07-20T10:00:00-03:00',
            status: StatusAgendamento.AGENDADO,
        });

        expect(agendamentoRepository.atualizar).toHaveBeenCalledWith(
            'agendamento-1',
            expect.objectContaining({ precoUnitario: novoServico.preco }),
        );
    });

    it('reagenda no limite configurado de 15 minutos', async () => {
        vi.stubEnv('MIN_ANTECEDENCIA_MINUTOS', '15');
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
        });
        vi.mocked(agendamentoRepository.atualizar).mockResolvedValue({
            ...agendamentoAtual,
            dataHoraInicio: new Date('2026-07-20T09:15:00-03:00'),
            dataHoraFim: new Date('2026-07-20T09:45:00-03:00'),
        });

        await expect(
            agendamentoService.atualizar('agendamento-1', {
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T09:15:00-03:00',
                status: StatusAgendamento.AGENDADO,
            }),
        ).resolves.toMatchObject({
            dataHoraInicio: new Date('2026-07-20T09:15:00-03:00'),
        });
    });

    it.each([
        ['concluído por booleano', { concluido: true }],
        ['com status concluído', { status: StatusAgendamento.CONCLUIDO }],
    ])('rejeita PUT CANCELADO em agendamento %s', async (_descricao, dados) => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            ...dados,
        });

        await expect(
            agendamentoService.atualizar('agendamento-1', {
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T11:00:00-03:00',
                status: StatusAgendamento.CANCELADO,
            }),
        ).rejects.toMatchObject({
            message: 'Agendamento concluído não pode ser cancelado.',
            statusCode: 409,
        });
        expect(agendamentoRepository.atualizar).not.toHaveBeenCalled();
    });

    it('permite PUT CANCELADO e estorna conclusão automática com flag desligada', async () => {
        vi.stubEnv('AUTO_CONCLUSAO_ENABLED', 'false');
        vi.stubEnv('AUTO_CONCLUSAO_A_PARTIR_DE', '');
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-1',
            concluido: true,
            concluidoPor: OrigemConclusaoAgendamento.AUTOMATICO,
            concluidoEm: new Date(),
        });
        vi.mocked(
            agendamentoRepository.estornarConclusaoAutomatica,
        ).mockResolvedValue({
            ...agendamentoAtual,
            status: StatusAgendamento.CANCELADO,
            concluido: false,
        });

        await expect(
            agendamentoService.atualizar('agendamento-1', {
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T11:00:00-03:00',
                status: StatusAgendamento.CANCELADO,
            }),
        ).resolves.toMatchObject({
            status: StatusAgendamento.CANCELADO,
            concluido: false,
        });

        expect(
            agendamentoRepository.estornarConclusaoAutomatica,
        ).toHaveBeenCalledOnce();
        expect(agendamentoRepository.atualizar).not.toHaveBeenCalled();
    });

    it.each([StatusAgendamento.AGENDADO, StatusAgendamento.CONFIRMADO])(
        'rejeita PUT CONCLUIDO vindo de %s',
        async (status) => {
            vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
                ...agendamentoAtual,
                status,
            });

            await expect(
                agendamentoService.atualizar('agendamento-1', {
                    clienteId: clienteBase.id,
                    servicoId: servicoBase.id,
                    dataHoraInicio: '2026-07-20T11:00:00-03:00',
                    status: StatusAgendamento.CONCLUIDO,
                }),
            ).rejects.toMatchObject({
                message:
                    'Para concluir um agendamento use a conclusão de pacote.',
                statusCode: 409,
            });
            expect(agendamentoRepository.atualizar).not.toHaveBeenCalled();
        },
    );

    it('permite PUT com status CONCLUIDO para remarcação', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            status: StatusAgendamento.CONCLUIDO,
        });
        vi.mocked(agendamentoRepository.atualizar).mockResolvedValue({
            ...agendamentoAtual,
            status: StatusAgendamento.CONCLUIDO,
            dataHoraInicio: new Date('2026-07-20T11:00:00-03:00'),
            dataHoraFim: new Date('2026-07-20T11:30:00-03:00'),
        });

        await expect(
            agendamentoService.atualizar('agendamento-1', {
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T11:00:00-03:00',
                status: StatusAgendamento.CONCLUIDO,
            }),
        ).resolves.toMatchObject({ status: StatusAgendamento.CONCLUIDO });
        expect(agendamentoRepository.atualizar).toHaveBeenCalledTimes(1);
    });

    it('chama notificação quando reagendamento muda horário', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
        });
        vi.mocked(agendamentoRepository.atualizar).mockResolvedValue({
            ...agendamentoAtual,
            dataHoraInicio: new Date('2026-07-20T11:00:00-03:00'),
            dataHoraFim: new Date('2026-07-20T11:30:00-03:00'),
            cliente: clienteBase,
            servico: servicoBase,
        });

        const resultado = await agendamentoService.atualizar('agendamento-1', {
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-20T11:00:00-03:00',
            status: StatusAgendamento.AGENDADO,
            notificarCliente: true,
        });

        expect(agendamentoRepository.atualizar).toHaveBeenCalledWith(
            'agendamento-1',
            expect.objectContaining({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: new Date('2026-07-20T11:00:00-03:00'),
                dataHoraFim: new Date('2026-07-20T11:30:00-03:00'),
                status: StatusAgendamento.AGENDADO,
            }),
        );
        expect(
            vi.mocked(agendamentoRepository.atualizar).mock.calls[0]?.[1],
        ).not.toHaveProperty('origem');
        expect(
            notificationMock.enviarNotificacaoWhatsApp,
        ).toHaveBeenCalledTimes(1);
        expect(notificationMock.enviarNotificacaoWhatsApp).toHaveBeenCalledWith(
            'reagendamento',
            clienteBase.telefone,
            expect.objectContaining({
                nomeCliente: clienteBase.nome,
                servico: servicoBase.nome,
            }),
        );
        expect(resultado.dataHoraInicio).toEqual(
            new Date('2026-07-20T11:00:00-03:00'),
        );
    });

    it('não chama notificação quando reagendamento não está marcado', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
        });
        vi.mocked(agendamentoRepository.atualizar).mockResolvedValue({
            ...agendamentoAtual,
            dataHoraInicio: new Date('2026-07-20T11:00:00-03:00'),
            dataHoraFim: new Date('2026-07-20T11:30:00-03:00'),
        });

        await agendamentoService.atualizar('agendamento-1', {
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-20T11:00:00-03:00',
            status: StatusAgendamento.AGENDADO,
            notificarCliente: false,
        });

        expect(
            notificationMock.enviarNotificacaoWhatsApp,
        ).not.toHaveBeenCalled();
    });

    it('não chama notificação quando reagendamento não muda horário nem serviço', async () => {
        vi.setSystemTime(new Date('2026-07-20T11:00:00Z'));
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
        });
        vi.mocked(agendamentoRepository.atualizar).mockResolvedValue({
            ...agendamentoAtual,
        });

        await agendamentoService.atualizar('agendamento-1', {
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-20T09:00:00-03:00',
            status: StatusAgendamento.AGENDADO,
            notificarCliente: true,
        });

        expect(
            notificationMock.enviarNotificacaoWhatsApp,
        ).not.toHaveBeenCalled();
    });

    it('mantém atualização quando envio de reagendamento falha', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
        });
        vi.mocked(agendamentoRepository.atualizar).mockResolvedValue({
            ...agendamentoAtual,
            dataHoraInicio: new Date('2026-07-20T11:00:00-03:00'),
            dataHoraFim: new Date('2026-07-20T11:30:00-03:00'),
        });
        notificationMock.enviarNotificacaoWhatsApp.mockRejectedValueOnce(
            new Error('Evolution indisponível'),
        );

        const resultado = await agendamentoService.atualizar('agendamento-1', {
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-20T11:00:00-03:00',
            status: StatusAgendamento.AGENDADO,
            notificarCliente: true,
        });

        expect(agendamentoRepository.atualizar).toHaveBeenCalledTimes(1);
        expect(resultado.id).toBe('agendamento-1');
    });

    it('notifica cancelamento quando marcado', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
        });
        vi.mocked(agendamentoRepository.cancelar).mockResolvedValue({
            ...agendamentoAtual,
            status: StatusAgendamento.CANCELADO,
        });

        await agendamentoService.cancelar('agendamento-1', true);

        expect(notificationMock.enviarNotificacaoWhatsApp).toHaveBeenCalledWith(
            'cancelamento',
            clienteBase.telefone,
            expect.objectContaining({
                nomeCliente: clienteBase.nome,
                servico: 'Corte masculino',
            }),
        );
        expect(geminiService.addToHistory).toHaveBeenCalledWith(
            clienteBase.telefone,
            'model',
            'Mensagem de notificação',
        );
    });

    it('não notifica cancelamento quando não marcado', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
        });
        vi.mocked(agendamentoRepository.cancelar).mockResolvedValue({
            ...agendamentoAtual,
            status: StatusAgendamento.CANCELADO,
        });

        await agendamentoService.cancelar('agendamento-1', false);

        expect(
            notificationMock.enviarNotificacaoWhatsApp,
        ).not.toHaveBeenCalled();
    });

    it('mantém cancelamento quando envio de cancelamento falha', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
        });
        vi.mocked(agendamentoRepository.cancelar).mockResolvedValue({
            ...agendamentoAtual,
            status: StatusAgendamento.CANCELADO,
        });
        notificationMock.enviarNotificacaoWhatsApp.mockRejectedValueOnce(
            new Error('Evolution indisponível'),
        );

        const resultado = await agendamentoService.cancelar(
            'agendamento-1',
            true,
        );

        expect(agendamentoRepository.cancelar).toHaveBeenCalledWith(
            'agendamento-1',
        );
        expect(resultado.status).toBe(StatusAgendamento.CANCELADO);
    });

    it('rejeita reagendamento que sobrepõe horário de almoço', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
        });
        vi.mocked(servicoRepository.buscarPorId).mockResolvedValue({
            ...servicoBase,
            duracaoMinutos: 60,
        });

        await expect(
            agendamentoService.atualizar('agendamento-1', {
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T11:00:00-03:00',
                status: StatusAgendamento.AGENDADO,
            }),
        ).rejects.toMatchObject({
            name: 'AppError',
            message:
                'Agendamento não pode ocorrer no horário de almoço (11h30 às 12h00).',
            statusCode: 422,
        });

        expect(agendamentoRepository.atualizar).not.toHaveBeenCalled();
    });

    it('não revalida antecedência ou regras brandas quando horário e serviço não mudam', async () => {
        const foraDoExpediente = {
            ...agendamentoAtual,
            dataHoraInicio: new Date('2026-07-20T08:30:00-03:00'),
            dataHoraFim: new Date('2026-07-20T09:00:00-03:00'),
        };
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue(
            foraDoExpediente,
        );
        vi.mocked(agendamentoRepository.atualizar).mockResolvedValue(
            foraDoExpediente,
        );

        await expect(
            agendamentoService.atualizar('agendamento-1', {
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-20T08:30:00-03:00',
                status: StatusAgendamento.CONFIRMADO,
            }),
        ).resolves.toMatchObject({
            dataHoraInicio: new Date('2026-07-20T08:30:00-03:00'),
        });

        expect(
            horarioFuncionamentoRepository.listarTodos,
        ).not.toHaveBeenCalled();
        expect(bloqueioRepository.buscarConflito).not.toHaveBeenCalled();
        expect(agendamentoRepository.buscarConflito).not.toHaveBeenCalled();
    });

    it('exige override ao mover horário para fora do expediente', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue(
            agendamentoAtual,
        );
        vi.mocked(agendamentoRepository.atualizar).mockResolvedValue(
            agendamentoAtual,
        );

        await expect(
            agendamentoService.atualizar('agendamento-1', {
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-21T08:30:00-03:00',
                status: StatusAgendamento.AGENDADO,
            }),
        ).rejects.toMatchObject({
            statusCode: 422,
            details: {
                code: 'FORA_DO_EXPEDIENTE',
                motivos: ['fora_funcionamento'],
            },
        });
        expect(agendamentoRepository.atualizar).not.toHaveBeenCalled();

        await expect(
            agendamentoService.atualizar('agendamento-1', {
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-21T08:30:00-03:00',
                status: StatusAgendamento.AGENDADO,
                permitirForaDoExpediente: true,
            }),
        ).resolves.toBeDefined();
        expect(agendamentoRepository.atualizar).toHaveBeenCalledTimes(1);
    });

    it('ignora override explícito quando reagendamento tem origem Gemini', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue(
            agendamentoAtual,
        );

        await expect(
            agendamentoService.atualizar('agendamento-1', {
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                dataHoraInicio: '2026-07-21T08:30:00-03:00',
                status: StatusAgendamento.AGENDADO,
                origem: 'GEMINI',
                permitirForaDoExpediente: true,
            }),
        ).rejects.toMatchObject({
            statusCode: 422,
            details: {
                code: 'FORA_DO_EXPEDIENTE',
                motivos: ['fora_funcionamento'],
            },
        });
        expect(agendamentoRepository.atualizar).not.toHaveBeenCalled();
    });
});

describe('agendamento.service.atualizar com pacote do catálogo', () => {
    const dataHoraInicio = '2026-07-20T09:00:00-03:00';
    const dadosPacote = {
        clienteId: clienteBase.id,
        servicoId: servicoBase.id,
        pacoteId: 'pacote-1',
        dataHoraInicio,
        status: StatusAgendamento.AGENDADO,
    };
    const lockAgendamento = {
        clienteId: clienteBase.id,
        pacoteClienteId: null,
        status: StatusAgendamento.AGENDADO,
        concluido: false,
    };

    function prepararAtualizacao(
        agendamento = agendamentoAtual,
        lock = lockAgendamento,
    ) {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue(
            agendamento as never,
        );
        vi.mocked(
            agendamentoRepository.atualizarComPacoteDoCatalogoNaTransacao,
        ).mockImplementation(async (_tx, _id, dados, resolver) => {
            const pacoteClienteId = await resolver(
                transacaoMock as never,
                lock,
            );
            return {
                ...agendamentoAtual,
                ...dados,
                pacoteClienteId,
                numeroNoPacote: 1,
            } as never;
        });
    }

    function pacoteAtivo(overrides: Record<string, unknown> = {}) {
        return {
            id: 'pacote-cliente-1',
            clienteId: clienteBase.id,
            pacoteId: 'pacote-1',
            status: 'ATIVO',
            pacote: {
                servicos: [{ servicoId: servicoBase.id, quantidadeTotal: 3 }],
            },
            servicos: [
                {
                    servicoId: servicoBase.id,
                    quantidadeTotal: 3,
                    usosAnteriores: 0,
                    quantidadeRestante: 2,
                },
            ],
            ...overrides,
        };
    }

    it('cria ciclo e atualiza agendamento dentro da mesma transação', async () => {
        prepararAtualizacao();
        vi.mocked(
            pacoteClienteRepository.buscarAtivoPorClienteId,
        ).mockResolvedValue(null);
        transacaoMock.pacote.findUnique.mockResolvedValue({
            id: 'pacote-1',
            arquivadoEm: null,
            servicos: [{ servicoId: servicoBase.id, quantidadeTotal: 3 }],
        });
        vi.mocked(pacoteClienteRepository.criarNaTransacao).mockResolvedValue({
            id: 'pacote-cliente-1',
        } as never);

        const resultado = await agendamentoService.atualizar(
            'agendamento-1',
            dadosPacote,
        );

        expect(pacoteClienteRepository.transacionar).toHaveBeenCalledOnce();
        expect(pacoteClienteRepository.criarNaTransacao).toHaveBeenCalledWith(
            transacaoMock,
            expect.objectContaining({
                clienteId: clienteBase.id,
                pacoteId: 'pacote-1',
                servicos: [
                    {
                        servicoId: servicoBase.id,
                        quantidadeTotal: 3,
                        usosAnteriores: 0,
                    },
                ],
            }),
        );
        expect(resultado).toMatchObject({
            pacoteClienteId: 'pacote-cliente-1',
            numeroNoPacote: 1,
        });
    });

    it('reutiliza ciclo ativo do mesmo pacote', async () => {
        prepararAtualizacao();
        vi.mocked(
            pacoteClienteRepository.buscarAtivoPorClienteId,
        ).mockResolvedValue(pacoteAtivo() as never);

        await agendamentoService.atualizar('agendamento-1', dadosPacote);

        expect(pacoteClienteRepository.criarNaTransacao).not.toHaveBeenCalled();
        expect(
            agendamentoRepository.atualizarComPacoteDoCatalogoNaTransacao,
        ).toHaveBeenCalledOnce();
    });

    it('permite horário passado sem concluir ou debitar saldo no PUT', async () => {
        vi.setSystemTime(new Date('2026-07-20T18:00:00Z'));
        prepararAtualizacao();
        vi.mocked(
            pacoteClienteRepository.buscarAtivoPorClienteId,
        ).mockResolvedValue(pacoteAtivo() as never);

        await expect(
            agendamentoService.atualizar('agendamento-1', {
                ...dadosPacote,
                dataHoraInicio: '2026-07-20T10:00:00-03:00',
            }),
        ).resolves.toMatchObject({ pacoteClienteId: 'pacote-cliente-1' });

        expect(agendamentoRepository.concluirComPacote).not.toHaveBeenCalled();
    });

    it('rejeita outro pacote ativo com conflito', async () => {
        prepararAtualizacao();
        vi.mocked(
            pacoteClienteRepository.buscarAtivoPorClienteId,
        ).mockResolvedValue(pacoteAtivo({ pacoteId: 'pacote-outro' }) as never);

        await expect(
            agendamentoService.atualizar('agendamento-1', dadosPacote),
        ).rejects.toMatchObject({ statusCode: 409 });
        expect(pacoteClienteRepository.criarNaTransacao).not.toHaveBeenCalled();
    });

    it('rejeita serviço fora do pacote', async () => {
        prepararAtualizacao();
        vi.mocked(
            pacoteClienteRepository.buscarAtivoPorClienteId,
        ).mockResolvedValue(
            pacoteAtivo({ pacote: { servicos: [] }, servicos: [] }) as never,
        );

        await expect(
            agendamentoService.atualizar('agendamento-1', dadosPacote),
        ).rejects.toMatchObject({
            statusCode: 400,
            message: 'Este serviço não está incluso no pacote selecionado.',
        });
    });

    it('rejeita pacote arquivado', async () => {
        prepararAtualizacao();
        vi.mocked(
            pacoteClienteRepository.buscarAtivoPorClienteId,
        ).mockResolvedValue(null);
        vi.mocked(
            pacoteRepository.bloquearParaCriacaoNaTransacao,
        ).mockResolvedValue({
            id: 'pacote-1',
            arquivadoEm: new Date('2026-07-01T00:00:00Z'),
        });

        await expect(
            agendamentoService.atualizar('agendamento-1', dadosPacote),
        ).rejects.toMatchObject({
            statusCode: 409,
            details: { code: 'PACOTE_ARQUIVADO' },
        });
        expect(pacoteClienteRepository.criarNaTransacao).not.toHaveBeenCalled();
    });

    it.each([
        ['concluído', { status: StatusAgendamento.CONCLUIDO, concluido: true }],
        ['cancelado', { status: StatusAgendamento.CANCELADO }],
    ])('bloqueia agendamento %s', async (_nome, estado) => {
        const agendamento = { ...agendamentoAtual, ...estado };
        prepararAtualizacao(
            agendamento as never,
            {
                ...lockAgendamento,
                ...estado,
            } as never,
        );

        await expect(
            agendamentoService.atualizar('agendamento-1', dadosPacote),
        ).rejects.toMatchObject({ statusCode: 409 });
        expect(pacoteClienteRepository.transacionar).not.toHaveBeenCalled();
    });

    it('rejeita vínculo existente e cliente divergente antes da transação', async () => {
        prepararAtualizacao({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-existente',
        } as never);
        await expect(
            agendamentoService.atualizar('agendamento-1', dadosPacote),
        ).rejects.toMatchObject({ statusCode: 409 });

        prepararAtualizacao({
            ...agendamentoAtual,
            clienteId: 'outro-cliente',
        } as never);
        await expect(
            agendamentoService.atualizar('agendamento-1', dadosPacote),
        ).rejects.toMatchObject({ statusCode: 400 });
        expect(pacoteClienteRepository.transacionar).not.toHaveBeenCalled();
    });

    it('não confirma ciclo nem executa efeitos externos se a reserva falha', async () => {
        let cicloPendente = false;
        let cicloCommitado = false;
        prepararAtualizacao();
        vi.mocked(
            pacoteClienteRepository.buscarAtivoPorClienteId,
        ).mockResolvedValue(null);
        transacaoMock.pacote.findUnique.mockResolvedValue({
            id: 'pacote-1',
            arquivadoEm: null,
            servicos: [{ servicoId: servicoBase.id, quantidadeTotal: 3 }],
        });
        vi.mocked(
            pacoteClienteRepository.criarNaTransacao,
        ).mockImplementationOnce(async () => {
            cicloPendente = true;
            return { id: 'pacote-cliente-1' } as never;
        });
        vi.mocked(pacoteClienteRepository.transacionar).mockImplementationOnce(
            async (operation) => {
                const resultado = await operation(transacaoMock as never);
                cicloCommitado = cicloPendente;
                return resultado;
            },
        );
        vi.mocked(
            agendamentoRepository.atualizarComPacoteDoCatalogoNaTransacao,
        ).mockImplementation(async (_tx, _id, _dados, resolver) => {
            await resolver(transacaoMock as never, lockAgendamento);
            throw new AppError('Reserva sem número disponível.', 400);
        });

        await expect(
            agendamentoService.atualizar('agendamento-1', dadosPacote),
        ).rejects.toMatchObject({ statusCode: 400 });
        expect(cicloCommitado).toBe(false);
        expect(pacoteClienteRepository.criarNaTransacao).toHaveBeenCalledOnce();
        expect(enfileirarSincronizacao).not.toHaveBeenCalled();
        expect(
            notificationMock.enviarNotificacaoWhatsApp,
        ).not.toHaveBeenCalled();
    });

    it('executa sync e notificação somente após o commit', async () => {
        const eventos: string[] = [];
        const dados = {
            ...dadosPacote,
            dataHoraInicio: '2026-07-21T10:00:00-03:00',
            notificarCliente: true,
        };
        prepararAtualizacao();
        vi.mocked(
            pacoteClienteRepository.buscarAtivoPorClienteId,
        ).mockResolvedValue(pacoteAtivo() as never);
        vi.mocked(pacoteClienteRepository.transacionar).mockImplementation(
            async (operation) => {
                const resultado = await operation(transacaoMock as never);
                eventos.push('commit');
                return resultado;
            },
        );
        vi.mocked(enfileirarSincronizacao).mockImplementation(async () => {
            eventos.push('sync');
            return { total: 1, falhas: 0 };
        });
        notificationMock.enviarNotificacaoWhatsApp.mockImplementation(
            async () => {
                eventos.push('whatsapp');
                return 'Mensagem de notificação';
            },
        );

        await agendamentoService.atualizar('agendamento-1', dados);

        expect(eventos).toEqual(['commit', 'sync', 'whatsapp']);
    });
});

describe('agendamento.service vínculo automático WhatsApp', () => {
    const dadosGemini = {
        clienteId: clienteBase.id,
        servicoId: servicoBase.id,
        dataHoraInicio: '2026-07-20T10:00:00-03:00',
        origem: 'GEMINI' as const,
    };

    it('mantém Gemini avulso quando flag está desligada', async () => {
        vi.mocked(agendamentoRepository.criar).mockResolvedValue(
            agendamentoAtual,
        );

        await agendamentoService.criar(dadosGemini);

        expect(agendamentoRepository.criar).toHaveBeenCalledOnce();
        expect(pacoteClienteRepository.transacionar).not.toHaveBeenCalled();
    });

    it('vincula serviço elegível e retorna número/total do saldo do ciclo', async () => {
        vi.stubEnv('VINCULO_AUTOMATICO_WHATSAPP_ENABLED', 'true');
        vi.mocked(
            pacoteClienteRepository.buscarAtivoPorClienteId,
        ).mockResolvedValue({
            id: 'pacote-cliente-1',
            servicos: [
                {
                    servicoId: servicoBase.id,
                    quantidadeTotal: 3,
                    quantidadeRestante: 2,
                },
            ],
        } as never);
        vi.mocked(
            agendamentoRepository.reservarNumeroNoPacoteOportunistaNaTransacao,
        ).mockResolvedValue(2);
        vi.mocked(agendamentoRepository.criarNaTransacao).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-1',
            numeroNoPacote: 2,
        });

        const resultado =
            await agendamentoService.criarComResultado(dadosGemini);

        expect(resultado.pacote).toEqual({ numero: 2, total: 3 });
        expect(resultado.agendamento).toMatchObject({
            pacoteClienteId: 'pacote-cliente-1',
            numeroNoPacote: 2,
        });
        expect(
            vi.mocked(pacoteClienteRepository.buscarAtivoPorClienteId).mock
                .invocationCallOrder[0],
        ).toBeLessThan(
            vi.mocked(clienteRepository.bloquearParaCriacaoDePacote).mock
                .invocationCallOrder[0]!,
        );
        expect(
            vi.mocked(pacoteClienteRepository.buscarAtivoPorClienteId).mock
                .invocationCallOrder[1],
        ).toBeLessThan(
            vi.mocked(
                agendamentoRepository.reservarNumeroNoPacoteOportunistaNaTransacao,
            ).mock.invocationCallOrder[0]!,
        );
        expect(
            vi.mocked(
                agendamentoRepository.reservarNumeroNoPacoteOportunistaNaTransacao,
            ).mock.invocationCallOrder[0],
        ).toBeLessThan(
            vi.mocked(agendamentoRepository.criarNaTransacao).mock
                .invocationCallOrder[0]!,
        );
    });

    it('desconta o serviço principal do pacote quando há adicional', async () => {
        vi.stubEnv('VINCULO_AUTOMATICO_WHATSAPP_ENABLED', 'true');
        vi.mocked(servicoRepository.buscarPorId).mockImplementation(
            async (id) =>
                (id === 'sobrancelha'
                    ? { ...servicoBase, id, ehAdicional: true }
                    : { ...servicoBase, aceitaAdicional: true }) as never,
        );
        vi.mocked(
            pacoteClienteRepository.buscarAtivoPorClienteId,
        ).mockResolvedValue({
            id: 'pacote-cliente-1',
            servicos: [
                {
                    servicoId: servicoBase.id,
                    quantidadeTotal: 3,
                    quantidadeRestante: 2,
                },
            ],
        } as never);
        vi.mocked(
            agendamentoRepository.reservarNumeroNoPacoteOportunistaNaTransacao,
        ).mockResolvedValue(2);
        vi.mocked(agendamentoRepository.criarNaTransacao).mockResolvedValue(
            agendamentoAtual,
        );

        await agendamentoService.criarComResultado({
            ...dadosGemini,
            servicoAdicionalId: 'sobrancelha',
        });

        expect(
            agendamentoRepository.reservarNumeroNoPacoteOportunistaNaTransacao,
        ).toHaveBeenCalledWith(
            expect.anything(),
            'pacote-cliente-1',
            servicoBase.id,
        );
        expect(agendamentoRepository.criarNaTransacao).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({
                servicoId: servicoBase.id,
                servicoAdicionalId: 'sobrancelha',
                pacoteClienteId: 'pacote-cliente-1',
                numeroNoPacote: 2,
            }),
        );
    });

    it('vincula ciclo ativo de pacote arquivado sem checar catálogo', async () => {
        vi.stubEnv('VINCULO_AUTOMATICO_WHATSAPP_ENABLED', 'true');
        vi.mocked(
            pacoteClienteRepository.buscarAtivoPorClienteId,
        ).mockResolvedValue({
            id: 'pacote-cliente-1',
            pacoteId: 'pacote-1',
            status: 'ATIVO',
            pacote: { arquivadoEm: new Date('2026-07-01T00:00:00Z') },
            servicos: [
                {
                    servicoId: servicoBase.id,
                    quantidadeTotal: 3,
                    quantidadeRestante: 2,
                },
            ],
        } as never);
        vi.mocked(
            agendamentoRepository.reservarNumeroNoPacoteOportunistaNaTransacao,
        ).mockResolvedValue(2);
        vi.mocked(agendamentoRepository.criarNaTransacao).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-1',
            numeroNoPacote: 2,
        });

        const resultado =
            await agendamentoService.criarComResultado(dadosGemini);

        expect(resultado.pacote).toEqual({ numero: 2, total: 3 });
        expect(resultado.agendamento).toMatchObject({
            pacoteClienteId: 'pacote-cliente-1',
            numeroNoPacote: 2,
        });
        expect(
            pacoteRepository.bloquearParaCriacaoNaTransacao,
        ).not.toHaveBeenCalled();
        expect(transacaoMock.pacote.findUnique).not.toHaveBeenCalled();
    });

    it.each([
        {
            motivo: 'SEM_CICLO',
            pacoteCliente: null,
            reservaOportunista: false,
        },
        {
            motivo: 'SERVICO_FORA_DO_PACOTE',
            pacoteCliente: { id: 'pc-1', servicos: [] },
            reservaOportunista: false,
        },
        {
            motivo: 'SEM_SALDO',
            pacoteCliente: {
                id: 'pc-1',
                servicos: [
                    {
                        servicoId: servicoBase.id,
                        quantidadeTotal: 2,
                        quantidadeRestante: 0,
                    },
                ],
            },
            reservaOportunista: false,
        },
        {
            motivo: 'SEM_NUMERO_LIVRE',
            pacoteCliente: {
                id: 'pc-1',
                servicos: [
                    {
                        servicoId: servicoBase.id,
                        quantidadeTotal: 1,
                        quantidadeRestante: 1,
                    },
                ],
            },
            reservaOportunista: true,
        },
    ])('faz fallback avulso por $motivo', async (caso) => {
        vi.stubEnv('VINCULO_AUTOMATICO_WHATSAPP_ENABLED', 'true');
        vi.mocked(
            pacoteClienteRepository.buscarAtivoPorClienteId,
        ).mockResolvedValue(caso.pacoteCliente as never);
        vi.mocked(agendamentoRepository.criar).mockResolvedValue(
            agendamentoAtual,
        );
        vi.mocked(
            agendamentoRepository.reservarNumeroNoPacoteOportunistaNaTransacao,
        ).mockResolvedValue(null);
        vi.mocked(agendamentoRepository.criarNaTransacao).mockResolvedValue(
            agendamentoAtual,
        );
        const log = vi.spyOn(console, 'info').mockImplementation(() => {});

        const resultado =
            await agendamentoService.criarComResultado(dadosGemini);

        expect(resultado.pacote).toBeUndefined();
        if (caso.motivo === 'SEM_NUMERO_LIVRE') {
            expect(
                agendamentoRepository.criarNaTransacao,
            ).toHaveBeenCalledOnce();
            expect(agendamentoRepository.criar).not.toHaveBeenCalled();
        } else {
            expect(agendamentoRepository.criar).toHaveBeenCalledOnce();
            expect(
                pacoteClienteRepository.buscarAtivoPorClienteId,
            ).toHaveBeenCalledOnce();
            expect(pacoteClienteRepository.transacionar).not.toHaveBeenCalled();
            expect(
                clienteRepository.bloquearParaCriacaoDePacote,
            ).not.toHaveBeenCalled();
            expect(
                agendamentoRepository.criarNaTransacao,
            ).not.toHaveBeenCalled();
        }
        expect(
            agendamentoRepository.reservarNumeroNoPacoteOportunistaNaTransacao,
        ).toHaveBeenCalledTimes(caso.reservaOportunista ? 1 : 0);
        expect(log).toHaveBeenCalledWith(
            JSON.stringify({
                evento: 'vinculo_automatico_whatsapp_fallback',
                motivo: caso.motivo,
            }),
        );
        expect(String(log.mock.calls[0]?.[0])).not.toContain(clienteBase.id);
        log.mockRestore();
    });

    it('mede pré-checagem e outbox com fases fixas sem registrar PII', async () => {
        vi.stubEnv('VINCULO_AUTOMATICO_WHATSAPP_ENABLED', 'true');
        vi.stubEnv('CONFIRMATION_TIMING_ENABLED', 'true');
        vi.mocked(
            pacoteClienteRepository.buscarAtivoPorClienteId,
        ).mockResolvedValue(null);
        vi.mocked(agendamentoRepository.criar).mockResolvedValue(
            agendamentoAtual,
        );
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});

        await agendamentoService.criarComResultado(dadosGemini);

        const records = info.mock.calls
            .filter(([event]) => event === 'confirmation_timing')
            .map(([, fields]) => fields as Record<string, unknown>);
        expect(records.map((record) => record.phase)).toEqual(
            expect.arrayContaining([
                'pre_check_pacote',
                'criacao_transacao',
                'outbox',
            ]),
        );
        expect(
            records.every(
                (record) =>
                    Object.keys(record).sort().join(',') === 'durationMs,phase',
            ),
        ).toBe(true);
        expect(JSON.stringify(records)).not.toContain(clienteBase.id);
        info.mockRestore();
    });

    it('não transforma conflito do INSERT em fallback avulso', async () => {
        vi.stubEnv('VINCULO_AUTOMATICO_WHATSAPP_ENABLED', 'true');
        vi.mocked(
            pacoteClienteRepository.buscarAtivoPorClienteId,
        ).mockResolvedValue({
            id: 'pc-1',
            servicos: [
                {
                    servicoId: servicoBase.id,
                    quantidadeTotal: 1,
                    quantidadeRestante: 1,
                },
            ],
        } as never);
        vi.mocked(
            agendamentoRepository.reservarNumeroNoPacoteOportunistaNaTransacao,
        ).mockResolvedValue(1);
        vi.mocked(agendamentoRepository.criarNaTransacao).mockRejectedValue(
            new AppError('Já existe um agendamento nesse horário.', 409),
        );
        const log = vi.spyOn(console, 'info').mockImplementation(() => {});

        await expect(
            agendamentoService.criarComResultado(dadosGemini),
        ).rejects.toMatchObject({ statusCode: 409 });

        expect(agendamentoRepository.criarNaTransacao).toHaveBeenCalledOnce();
        expect(log).not.toHaveBeenCalled();
        log.mockRestore();
    });

    it('não vincula origem do painel mesmo com flag ligada', async () => {
        vi.stubEnv('VINCULO_AUTOMATICO_WHATSAPP_ENABLED', 'true');
        vi.mocked(agendamentoRepository.criar).mockResolvedValue(
            agendamentoAtual,
        );

        await agendamentoService.criar({
            ...dadosGemini,
            origem: 'PAINEL',
        });

        expect(agendamentoRepository.criar).toHaveBeenCalledOnce();
        expect(pacoteClienteRepository.transacionar).not.toHaveBeenCalled();
    });
});

describe('agendamento.service.criar com pacoteClienteId', () => {
    it('rejeita quando pacoteCliente informado não existe', async () => {
        vi.mocked(pacoteClienteRepository.buscarPorId).mockResolvedValue(null);

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                pacoteClienteId: 'pacote-cliente-1',
                dataHoraInicio: '2026-07-20T10:00:00-03:00',
            }),
        ).rejects.toMatchObject({
            name: 'AppError',
            message: 'Pacote do cliente não encontrado.',
            statusCode: 404,
        });

        expect(agendamentoRepository.criar).not.toHaveBeenCalled();
    });

    it('rejeita quando pacoteCliente não está ativo', async () => {
        vi.mocked(pacoteClienteRepository.buscarPorId).mockResolvedValue({
            id: 'pacote-cliente-1',
            status: 'FINALIZADO',
            servicos: [],
        } as never);

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                pacoteClienteId: 'pacote-cliente-1',
                dataHoraInicio: '2026-07-20T10:00:00-03:00',
            }),
        ).rejects.toMatchObject({
            name: 'AppError',
            message: 'Pacote do cliente não está ativo.',
            statusCode: 400,
        });

        expect(agendamentoRepository.criar).not.toHaveBeenCalled();
    });

    it('rejeita serviço esgotado mesmo com outro serviço ainda disponível', async () => {
        vi.mocked(pacoteClienteRepository.buscarPorId).mockResolvedValue({
            id: 'pacote-cliente-1',
            status: 'ATIVO',
            pacote: { servicos: [{ servicoId: servicoBase.id }] },
            servicos: [
                { servicoId: servicoBase.id, quantidadeRestante: 0 },
                { servicoId: 'outro-servico', quantidadeRestante: 2 },
            ],
        } as never);

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                pacoteClienteId: 'pacote-cliente-1',
                dataHoraInicio: '2026-07-20T10:00:00-03:00',
            }),
        ).rejects.toMatchObject({
            name: 'AppError',
            message: 'Pacote do cliente está esgotado.',
            statusCode: 400,
        });

        expect(agendamentoRepository.criar).not.toHaveBeenCalled();
    });

    it('aceita quando pacoteCliente está ativo e com saldo', async () => {
        vi.mocked(pacoteClienteRepository.buscarPorId).mockResolvedValue({
            id: 'pacote-cliente-1',
            status: 'ATIVO',
            pacote: {
                servicos: [{ servicoId: servicoBase.id }],
            },
            servicos: [{ servicoId: servicoBase.id, quantidadeRestante: 2 }],
        } as never);
        vi.mocked(
            agendamentoRepository.criarComNumeroNoPacote,
        ).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-1',
        });

        await agendamentoService.criar({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            pacoteClienteId: 'pacote-cliente-1',
            dataHoraInicio: '2026-07-20T10:00:00-03:00',
        });

        expect(
            agendamentoRepository.criarComNumeroNoPacote,
        ).toHaveBeenCalledWith(
            expect.objectContaining({
                pacoteClienteId: 'pacote-cliente-1',
                origem: OrigemAgendamento.PAINEL,
            }),
            'pacote-cliente-1',
            servicoBase.id,
        );
    });

    it('cria e conclui pacote retroativo encerrado no fluxo transacional', async () => {
        vi.setSystemTime(new Date('2026-07-20T16:00:00Z'));
        vi.mocked(pacoteClienteRepository.buscarPorId).mockResolvedValue({
            id: 'pacote-cliente-1',
            status: 'ATIVO',
            pacote: { servicos: [{ servicoId: servicoBase.id }] },
            servicos: [{ servicoId: servicoBase.id, quantidadeRestante: 2 }],
        } as never);
        vi.mocked(
            agendamentoRepository.criarEConcluirRetroativoComPacote,
        ).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-1',
            numeroNoPacote: 2,
            concluido: true,
        } as never);

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                pacoteClienteId: 'pacote-cliente-1',
                dataHoraInicio: '2026-07-17T10:00:00-03:00',
                registroRetroativo: true,
            }),
        ).resolves.toMatchObject({ concluido: true });

        expect(
            agendamentoRepository.criarEConcluirRetroativoComPacote,
        ).toHaveBeenCalledWith(
            expect.objectContaining({
                pacoteClienteId: 'pacote-cliente-1',
                status: StatusAgendamento.AGENDADO,
            }),
            'pacote-cliente-1',
            servicoBase.id,
        );
        expect(
            agendamentoRepository.criarComNumeroNoPacote,
        ).not.toHaveBeenCalled();
    });

    it('mantém pacote retroativo ainda em andamento como não concluído', async () => {
        vi.mocked(pacoteClienteRepository.buscarPorId).mockResolvedValue({
            id: 'pacote-cliente-1',
            status: 'ATIVO',
            pacote: { servicos: [{ servicoId: servicoBase.id }] },
            servicos: [{ servicoId: servicoBase.id, quantidadeRestante: 2 }],
        } as never);
        vi.mocked(
            agendamentoRepository.criarComNumeroNoPacote,
        ).mockResolvedValue({ ...agendamentoAtual, concluido: false } as never);

        await agendamentoService.criar({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            pacoteClienteId: 'pacote-cliente-1',
            dataHoraInicio: '2026-07-20T09:00:00-03:00',
            registroRetroativo: true,
        });

        expect(
            agendamentoRepository.criarComNumeroNoPacote,
        ).toHaveBeenCalledOnce();
        expect(
            agendamentoRepository.criarEConcluirRetroativoComPacote,
        ).not.toHaveBeenCalled();
    });

    it('rejeita quando serviço não está incluso no pacote selecionado', async () => {
        vi.mocked(pacoteClienteRepository.buscarPorId).mockResolvedValue({
            id: 'pacote-cliente-1',
            status: 'ATIVO',
            pacote: {
                servicos: [{ servicoId: 'outro-servico' }],
            },
            servicos: [],
        } as never);

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                pacoteClienteId: 'pacote-cliente-1',
                dataHoraInicio: '2026-07-20T10:00:00-03:00',
            }),
        ).rejects.toMatchObject({
            name: 'AppError',
            message: 'Este serviço não está incluso no pacote selecionado.',
            statusCode: 400,
        });

        expect(agendamentoRepository.criar).not.toHaveBeenCalled();
    });
});

describe('agendamento.service.criar com pacoteId', () => {
    const dataHoraInicio = '2026-07-24T10:00:00-03:00';

    beforeEach(() => {
        transacaoMock.pacote.findUnique.mockReset();
        vi.mocked(
            pacoteClienteRepository.buscarAtivoPorClienteId,
        ).mockResolvedValue(null);
    });

    it('mantém criação sem pacote no caminho atual', async () => {
        vi.mocked(agendamentoRepository.criar).mockResolvedValue(
            agendamentoAtual,
        );

        await agendamentoService.criar({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio,
            origem: 'PAINEL',
        });

        expect(agendamentoRepository.criar).toHaveBeenCalledOnce();
        expect(pacoteClienteRepository.transacionar).not.toHaveBeenCalled();
    });

    it('cria pacote, saldo e agendamento dentro da transação', async () => {
        const servicoComPreco = {
            ...servicoBase,
            preco: new Prisma.Decimal('42.50'),
        };
        vi.mocked(servicoRepository.buscarPorId).mockResolvedValue(
            servicoComPreco as never,
        );
        transacaoMock.pacote.findUnique.mockResolvedValue({
            id: 'pacote-1',
            arquivadoEm: null,
            servicos: [{ servicoId: servicoBase.id, quantidadeTotal: 3 }],
        });
        vi.mocked(pacoteClienteRepository.criarNaTransacao).mockResolvedValue({
            id: 'pacote-cliente-1',
        } as never);
        vi.mocked(
            agendamentoRepository.criarComNumeroNoPacoteNaTransacao,
        ).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-1',
            numeroNoPacote: 1,
        });

        await agendamentoService.criar({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            pacoteId: 'pacote-1',
            dataHoraInicio,
            origem: 'PAINEL',
        });

        expect(
            vi.mocked(clienteRepository.bloquearParaCriacaoDePacote).mock
                .invocationCallOrder[0],
        ).toBeLessThan(
            vi.mocked(pacoteClienteRepository.buscarAtivoPorClienteId).mock
                .invocationCallOrder[0],
        );
        expect(pacoteClienteRepository.criarNaTransacao).toHaveBeenCalledWith(
            transacaoMock,
            expect.objectContaining({
                clienteId: clienteBase.id,
                pacoteId: 'pacote-1',
                servicos: [
                    {
                        servicoId: servicoBase.id,
                        quantidadeTotal: 3,
                        usosAnteriores: 0,
                    },
                ],
            }),
        );
        expect(
            agendamentoRepository.criarComNumeroNoPacoteNaTransacao,
        ).toHaveBeenCalledWith(
            transacaoMock,
            expect.objectContaining({
                pacoteClienteId: 'pacote-cliente-1',
                precoUnitario: servicoComPreco.preco,
                origem: OrigemAgendamento.PAINEL,
            }),
            'pacote-cliente-1',
            servicoBase.id,
        );
    });

    it('reutiliza pacote ativo correspondente', async () => {
        vi.mocked(
            pacoteClienteRepository.buscarAtivoPorClienteId,
        ).mockResolvedValue({
            id: 'pacote-cliente-1',
            pacoteId: 'pacote-1',
            status: 'ATIVO',
            pacote: {
                arquivadoEm: new Date('2026-07-01T00:00:00Z'),
                servicos: [
                    {
                        servicoId: servicoBase.id,
                        quantidadeTotal: 3,
                    },
                ],
            },
            servicos: [
                {
                    servicoId: servicoBase.id,
                    quantidadeRestante: 2,
                },
            ],
        } as never);
        vi.mocked(
            agendamentoRepository.criarComNumeroNoPacoteNaTransacao,
        ).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-1',
        });

        await agendamentoService.criar({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            pacoteId: 'pacote-1',
            dataHoraInicio,
            origem: 'PAINEL',
        });

        expect(pacoteClienteRepository.criarNaTransacao).not.toHaveBeenCalled();
        expect(
            pacoteRepository.bloquearParaCriacaoNaTransacao,
        ).not.toHaveBeenCalled();
        expect(transacaoMock.pacote.findUnique).not.toHaveBeenCalled();
        expect(
            agendamentoRepository.criarComNumeroNoPacoteNaTransacao,
        ).toHaveBeenCalledWith(
            transacaoMock,
            expect.objectContaining({ pacoteClienteId: 'pacote-cliente-1' }),
            'pacote-cliente-1',
            servicoBase.id,
        );
    });

    it('rejeita pacote solicitado diferente do ativo', async () => {
        vi.mocked(
            pacoteClienteRepository.buscarAtivoPorClienteId,
        ).mockResolvedValue({ id: 'pc-1', pacoteId: 'pacote-2' } as never);

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                pacoteId: 'pacote-1',
                dataHoraInicio,
                origem: 'PAINEL',
            }),
        ).rejects.toMatchObject({ statusCode: 409 });

        expect(
            agendamentoRepository.criarComNumeroNoPacoteNaTransacao,
        ).not.toHaveBeenCalled();
    });

    it('rejeita serviço ausente do pacote', async () => {
        transacaoMock.pacote.findUnique.mockResolvedValue({
            id: 'pacote-1',
            arquivadoEm: null,
            servicos: [],
        });

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                pacoteId: 'pacote-1',
                dataHoraInicio,
                origem: 'PAINEL',
            }),
        ).rejects.toMatchObject({ statusCode: 400 });
    });

    it('rejeita quantidade zero no serviço do catálogo', async () => {
        transacaoMock.pacote.findUnique.mockResolvedValue({
            id: 'pacote-1',
            arquivadoEm: null,
            servicos: [{ servicoId: servicoBase.id, quantidadeTotal: 0 }],
        });

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                pacoteId: 'pacote-1',
                dataHoraInicio,
                origem: 'PAINEL',
            }),
        ).rejects.toMatchObject({ statusCode: 400 });

        expect(pacoteClienteRepository.criarNaTransacao).not.toHaveBeenCalled();
    });

    it('rejeita pacote arquivado antes de criar novo ciclo', async () => {
        vi.mocked(
            pacoteRepository.bloquearParaCriacaoNaTransacao,
        ).mockResolvedValue({
            id: 'pacote-1',
            arquivadoEm: new Date('2026-07-01T00:00:00Z'),
        });

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                pacoteId: 'pacote-1',
                dataHoraInicio,
                origem: 'PAINEL',
            }),
        ).rejects.toMatchObject({
            statusCode: 409,
            details: { code: 'PACOTE_ARQUIVADO' },
        });
        expect(pacoteClienteRepository.criarNaTransacao).not.toHaveBeenCalled();
    });

    it('rejeita pacoteId junto com pacoteClienteId', async () => {
        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                pacoteId: 'pacote-1',
                pacoteClienteId: 'pc-1',
                dataHoraInicio,
                origem: 'PAINEL',
            }),
        ).rejects.toMatchObject({ statusCode: 400 });

        expect(pacoteClienteRepository.transacionar).not.toHaveBeenCalled();
    });

    it('rejeita pacote do catálogo fora da origem PAINEL', async () => {
        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                pacoteId: 'pacote-1',
                dataHoraInicio,
                origem: 'GEMINI',
            }),
        ).rejects.toMatchObject({ statusCode: 403 });

        expect(pacoteClienteRepository.transacionar).not.toHaveBeenCalled();
    });

    it('rejeita pacoteClienteId para origem GEMINI', async () => {
        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                pacoteClienteId: 'pc-1',
                dataHoraInicio,
                origem: 'GEMINI',
            }),
        ).rejects.toMatchObject({ statusCode: 403 });

        expect(
            agendamentoRepository.criarComNumeroNoPacote,
        ).not.toHaveBeenCalled();
    });
});

describe('agendamento.service.concluir', () => {
    it('rejeita quando agendamento não existe', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue(null);

        await expect(
            agendamentoService.concluir('agendamento-inexistente'),
        ).rejects.toMatchObject({
            name: 'AppError',
            message: 'Agendamento não encontrado.',
            statusCode: 404,
        });
    });

    it('rejeita conclusão de agendamento cancelado', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            status: StatusAgendamento.CANCELADO,
        });

        await expect(
            agendamentoService.concluir('agendamento-1'),
        ).rejects.toMatchObject({
            message: 'Agendamento cancelado não pode ser concluído.',
            statusCode: 409,
        });
        expect(agendamentoRepository.concluirComPacote).not.toHaveBeenCalled();
    });

    it('rejeita quando agendamento não está vinculado a pacote', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: null,
        });

        await expect(
            agendamentoService.concluir('agendamento-1'),
        ).rejects.toMatchObject({
            name: 'AppError',
            message: 'Agendamento não vinculado a pacote.',
            statusCode: 400,
        });

        expect(agendamentoRepository.concluirComPacote).not.toHaveBeenCalled();
    });

    it('rejeita idempotentemente quando agendamento já está concluído (não decrementa de novo)', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-1',
            concluido: true,
        });

        await expect(
            agendamentoService.concluir('agendamento-1'),
        ).rejects.toMatchObject({
            name: 'AppError',
            message: 'Agendamento já está concluído.',
            statusCode: 409,
        });

        expect(agendamentoRepository.concluirComPacote).not.toHaveBeenCalled();
    });

    it('conclui agendamento vinculado a pacote e decrementa quantidadeRestante', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-1',
            concluido: false,
        });
        vi.mocked(pacoteClienteRepository.buscarPorId).mockResolvedValue({
            id: 'pacote-cliente-1',
            status: 'ATIVO',
        } as never);
        vi.mocked(agendamentoRepository.concluirComPacote).mockResolvedValue({
            estado: 'CONCLUIDO',
            agendamento: {
                ...agendamentoAtual,
                pacoteClienteId: 'pacote-cliente-1',
                concluido: true,
            },
            pacoteCliente: {
                id: 'pacote-cliente-1',
                status: 'ATIVO',
            } as never,
            renovacao: { criada: false, motivo: 'SALDO_RESTANTE' },
        });

        const resultado = await agendamentoService.concluir('agendamento-1');

        expect(agendamentoRepository.concluirComPacote).toHaveBeenCalledWith(
            'agendamento-1',
            'pacote-cliente-1',
            servicoBase.id,
            OrigemConclusaoAgendamento.MANUAL,
            expect.any(Date),
        );
        expect(resultado).toMatchObject({ concluido: true });
    });

    it('rejeita estado de conclusão ausente no retorno do repository', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-1',
            concluido: false,
        });
        vi.mocked(pacoteClienteRepository.buscarPorId).mockResolvedValue({
            id: 'pacote-cliente-1',
            status: 'ATIVO',
        } as never);
        vi.mocked(agendamentoRepository.concluirComPacote).mockResolvedValue({
            agendamento: {
                ...agendamentoAtual,
                pacoteClienteId: 'pacote-cliente-1',
                concluido: true,
            },
            pacoteCliente: { id: 'pacote-cliente-1', status: 'ATIVO' } as never,
        } as never);

        await expect(
            agendamentoService.concluir('agendamento-1'),
        ).rejects.toMatchObject({
            message:
                'Estado de conclusão inválido retornado pelo repository: undefined.',
            statusCode: 500,
        });
    });

    it('enfileira id após repository concluir com sucesso', async () => {
        vi.stubEnv('GOOGLE_CALENDAR_SYNC_ENABLED', 'true');
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-1',
        });
        vi.mocked(pacoteClienteRepository.buscarPorId).mockResolvedValue({
            id: 'pacote-cliente-1',
            status: 'ATIVO',
        } as never);
        vi.mocked(agendamentoRepository.concluirComPacote).mockResolvedValue({
            estado: 'CONCLUIDO',
            agendamento: {
                ...agendamentoAtual,
                pacoteClienteId: 'pacote-cliente-1',
                concluido: true,
            },
            pacoteCliente: { id: 'pacote-cliente-1', status: 'ATIVO' } as never,
            renovacao: { criada: false, motivo: 'SALDO_RESTANTE' },
        });

        await agendamentoService.concluir('agendamento-1');

        expect(googleSyncMock.state.idsEnfileirados).toEqual(['agendamento-1']);
        expect(enfileirarSincronizacao).toHaveBeenCalledWith(['agendamento-1']);
        expect(
            googleSyncMock.enfileirarSincronizacao.mock.invocationCallOrder[0],
        ).toBeGreaterThan(
            vi.mocked(agendamentoRepository.concluirComPacote).mock
                .invocationCallOrder[0],
        );
    });

    it('enfileira somente conclusão principal e irmãos concluídos', async () => {
        vi.stubEnv('GOOGLE_CALENDAR_SYNC_ENABLED', 'true');
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-1',
            loteId: 'lote-1',
        });
        vi.mocked(pacoteClienteRepository.buscarPorId).mockResolvedValue({
            id: 'pacote-cliente-1',
            status: 'ATIVO',
        } as never);
        vi.mocked(
            agendamentoRepository.listarSiblingsEditaveisDoLote,
        ).mockResolvedValue([
            { id: 'irmao-concluido' },
            { id: 'irmao-falhou' },
        ] as never);
        const resultadoRepository = (id: string) => ({
            estado: 'CONCLUIDO' as const,
            agendamento: {
                ...agendamentoAtual,
                id,
                pacoteClienteId: 'pacote-cliente-1',
                concluido: true,
            },
            pacoteCliente: { id: 'pacote-cliente-1', status: 'ATIVO' } as never,
            renovacao: { criada: false, motivo: 'SALDO_RESTANTE' },
        });
        vi.mocked(agendamentoRepository.concluirComPacote)
            .mockResolvedValueOnce(resultadoRepository('agendamento-1'))
            .mockResolvedValueOnce(resultadoRepository('irmao-concluido'))
            .mockRejectedValueOnce(new Error('repository failure'));
        vi.spyOn(console, 'error').mockImplementation(() => {});

        const agora = new Date('2026-07-20T12:00:00Z');
        await agendamentoService.concluir('agendamento-1', true, agora);

        expect(
            agendamentoRepository.listarSiblingsEditaveisDoLote,
        ).toHaveBeenCalledWith('lote-1', 'agendamento-1', agora);
        expect(googleSyncMock.state.idsEnfileirados).toEqual([
            'agendamento-1',
            'irmao-concluido',
        ]);
        expect(enfileirarSincronizacao).toHaveBeenCalledWith([
            'agendamento-1',
            'irmao-concluido',
        ]);
    });

    it('não falha conclusão quando enfileiramento rejeita', async () => {
        vi.stubEnv('GOOGLE_CALENDAR_SYNC_ENABLED', 'true');
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-1',
        });
        vi.mocked(pacoteClienteRepository.buscarPorId).mockResolvedValue({
            id: 'pacote-cliente-1',
            status: 'ATIVO',
        } as never);
        vi.mocked(agendamentoRepository.concluirComPacote).mockResolvedValue({
            estado: 'CONCLUIDO',
            agendamento: {
                ...agendamentoAtual,
                pacoteClienteId: 'pacote-cliente-1',
                concluido: true,
            },
            pacoteCliente: { id: 'pacote-cliente-1', status: 'ATIVO' } as never,
            renovacao: { criada: false, motivo: 'SALDO_RESTANTE' },
        });
        vi.mocked(enfileirarSincronizacao).mockRejectedValueOnce(
            new Error('outbox unavailable'),
        );

        await expect(
            agendamentoService.concluir('agendamento-1'),
        ).resolves.toMatchObject({ concluido: true });
    });

    it('não enfileira conclusão com flag desligada', async () => {
        vi.stubEnv('GOOGLE_CALENDAR_SYNC_ENABLED', 'false');
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-1',
        });
        vi.mocked(pacoteClienteRepository.buscarPorId).mockResolvedValue({
            id: 'pacote-cliente-1',
            status: 'ATIVO',
        } as never);
        vi.mocked(agendamentoRepository.concluirComPacote).mockResolvedValue({
            estado: 'CONCLUIDO',
            agendamento: {
                ...agendamentoAtual,
                pacoteClienteId: 'pacote-cliente-1',
                concluido: true,
            },
            pacoteCliente: { id: 'pacote-cliente-1', status: 'ATIVO' } as never,
            renovacao: { criada: false, motivo: 'SALDO_RESTANTE' },
        });

        await agendamentoService.concluir('agendamento-1');

        expect(googleSyncMock.state.idsEnfileirados).toEqual([]);
    });

    it('permite reparar status CONCLUIDO ainda não marcado como concluído', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            status: StatusAgendamento.CONCLUIDO,
            pacoteClienteId: 'pacote-cliente-1',
            concluido: false,
        });
        vi.mocked(pacoteClienteRepository.buscarPorId).mockResolvedValue({
            id: 'pacote-cliente-1',
            status: 'ATIVO',
        } as never);
        vi.mocked(agendamentoRepository.concluirComPacote).mockResolvedValue({
            estado: 'CONCLUIDO',
            agendamento: {
                ...agendamentoAtual,
                status: StatusAgendamento.CONCLUIDO,
                pacoteClienteId: 'pacote-cliente-1',
                concluido: true,
            },
            pacoteCliente: { id: 'pacote-cliente-1', status: 'ATIVO' } as never,
            renovacao: { criada: false, motivo: 'SALDO_RESTANTE' },
        });

        await expect(
            agendamentoService.concluir('agendamento-1'),
        ).resolves.toMatchObject({ concluido: true });
        expect(agendamentoRepository.concluirComPacote).toHaveBeenCalledTimes(
            1,
        );
    });

    it('rejeita conclusão quando o pacote do cliente não está ativo (ex: cancelado)', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-1',
            concluido: false,
        });
        vi.mocked(pacoteClienteRepository.buscarPorId).mockResolvedValue({
            id: 'pacote-cliente-1',
            status: 'CANCELADO',
        } as never);

        await expect(
            agendamentoService.concluir('agendamento-1'),
        ).rejects.toMatchObject({
            name: 'AppError',
            message:
                'Não é possível concluir: pacote do cliente não está ativo.',
            statusCode: 409,
        });

        expect(agendamentoRepository.concluirComPacote).not.toHaveBeenCalled();
    });
});

describe('agendamento.service.vincularPacote', () => {
    const pacoteClienteAtivo = {
        id: 'pacote-cliente-1',
        clienteId: clienteBase.id,
        status: 'ATIVO',
        pacote: {
            servicos: [{ servicoId: servicoBase.id }],
        },
        servicos: [{ servicoId: servicoBase.id, quantidadeRestante: 5 }],
    };

    it('vincula pacote a agendamento existente sem vínculo prévio', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: null,
        });
        vi.mocked(pacoteClienteRepository.buscarPorId).mockResolvedValue(
            pacoteClienteAtivo as never,
        );
        vi.mocked(
            agendamentoRepository.atualizarPacoteClienteId,
        ).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-1',
        });

        const resultado = await agendamentoService.vincularPacote(
            'agendamento-1',
            'pacote-cliente-1',
        );

        expect(
            agendamentoRepository.atualizarPacoteClienteId,
        ).toHaveBeenCalledWith('agendamento-1', 'pacote-cliente-1');
        expect(resultado.pacoteClienteId).toBe('pacote-cliente-1');
    });

    it('troca vínculo existente diretamente, sem exigir desvincular antes', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-antigo',
        });
        vi.mocked(pacoteClienteRepository.buscarPorId).mockResolvedValue(
            pacoteClienteAtivo as never,
        );
        vi.mocked(
            agendamentoRepository.atualizarPacoteClienteId,
        ).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-1',
        });

        await agendamentoService.vincularPacote(
            'agendamento-1',
            'pacote-cliente-1',
        );

        expect(
            agendamentoRepository.atualizarPacoteClienteId,
        ).toHaveBeenCalledWith('agendamento-1', 'pacote-cliente-1');
    });

    it('rejeita quando agendamento não existe', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue(null);

        await expect(
            agendamentoService.vincularPacote(
                'agendamento-inexistente',
                'pacote-cliente-1',
            ),
        ).rejects.toMatchObject({
            name: 'AppError',
            message: 'Agendamento não encontrado.',
            statusCode: 404,
        });

        expect(
            agendamentoRepository.atualizarPacoteClienteId,
        ).not.toHaveBeenCalled();
    });

    it('rejeita quando agendamento está concluído', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            status: StatusAgendamento.CONCLUIDO,
            concluido: true,
        });

        await expect(
            agendamentoService.vincularPacote(
                'agendamento-1',
                'pacote-cliente-1',
            ),
        ).rejects.toMatchObject({
            name: 'AppError',
            message:
                'Não é possível alterar vínculo de pacote em agendamento concluído ou cancelado.',
            statusCode: 409,
        });

        expect(pacoteClienteRepository.buscarPorId).not.toHaveBeenCalled();
        expect(
            agendamentoRepository.atualizarPacoteClienteId,
        ).not.toHaveBeenCalled();
    });

    it('rejeita quando agendamento está cancelado', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            status: StatusAgendamento.CANCELADO,
        });

        await expect(
            agendamentoService.vincularPacote(
                'agendamento-1',
                'pacote-cliente-1',
            ),
        ).rejects.toMatchObject({
            name: 'AppError',
            statusCode: 409,
        });

        expect(
            agendamentoRepository.atualizarPacoteClienteId,
        ).not.toHaveBeenCalled();
    });

    it('rejeita quando serviço do agendamento não está incluso no pacote', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
        });
        vi.mocked(pacoteClienteRepository.buscarPorId).mockResolvedValue({
            ...pacoteClienteAtivo,
            pacote: { servicos: [{ servicoId: 'outro-servico' }] },
        } as never);

        await expect(
            agendamentoService.vincularPacote(
                'agendamento-1',
                'pacote-cliente-1',
            ),
        ).rejects.toMatchObject({
            name: 'AppError',
            message: 'Este serviço não está incluso no pacote selecionado.',
            statusCode: 400,
        });

        expect(
            agendamentoRepository.atualizarPacoteClienteId,
        ).not.toHaveBeenCalled();
    });

    it('rejeita quando pacote pertence a outro cliente', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
        });
        vi.mocked(pacoteClienteRepository.buscarPorId).mockResolvedValue({
            ...pacoteClienteAtivo,
            clienteId: 'outro-cliente',
        } as never);

        await expect(
            agendamentoService.vincularPacote(
                'agendamento-1',
                'pacote-cliente-1',
            ),
        ).rejects.toMatchObject({
            name: 'AppError',
            message: 'Pacote não pertence ao cliente do agendamento.',
            statusCode: 400,
        });

        expect(
            agendamentoRepository.atualizarPacoteClienteId,
        ).not.toHaveBeenCalled();
    });
});

describe('agendamento.service.desvincularPacote', () => {
    it('desvincula pacote do agendamento sem afetar o pacote do cliente', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-1',
        });
        vi.mocked(
            agendamentoRepository.atualizarPacoteClienteId,
        ).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: null,
        });

        const resultado =
            await agendamentoService.desvincularPacote('agendamento-1');

        expect(
            agendamentoRepository.atualizarPacoteClienteId,
        ).toHaveBeenCalledWith('agendamento-1', null);
        expect(resultado.pacoteClienteId).toBeNull();
    });

    it('rejeita quando agendamento não existe', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue(null);

        await expect(
            agendamentoService.desvincularPacote('agendamento-inexistente'),
        ).rejects.toMatchObject({
            name: 'AppError',
            message: 'Agendamento não encontrado.',
            statusCode: 404,
        });

        expect(
            agendamentoRepository.atualizarPacoteClienteId,
        ).not.toHaveBeenCalled();
    });

    it('rejeita quando agendamento não tem vínculo de pacote', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: null,
        });

        await expect(
            agendamentoService.desvincularPacote('agendamento-1'),
        ).rejects.toMatchObject({
            name: 'AppError',
            message: 'Agendamento não está vinculado a pacote.',
            statusCode: 400,
        });

        expect(
            agendamentoRepository.atualizarPacoteClienteId,
        ).not.toHaveBeenCalled();
    });

    it('rejeita quando agendamento está concluído', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-1',
            status: StatusAgendamento.CONCLUIDO,
            concluido: true,
        });

        await expect(
            agendamentoService.desvincularPacote('agendamento-1'),
        ).rejects.toMatchObject({
            name: 'AppError',
            statusCode: 409,
        });

        expect(
            agendamentoRepository.atualizarPacoteClienteId,
        ).not.toHaveBeenCalled();
    });

    it('rejeita quando agendamento está cancelado', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-1',
            status: StatusAgendamento.CANCELADO,
        });

        await expect(
            agendamentoService.desvincularPacote('agendamento-1'),
        ).rejects.toMatchObject({
            name: 'AppError',
            statusCode: 409,
        });

        expect(
            agendamentoRepository.atualizarPacoteClienteId,
        ).not.toHaveBeenCalled();
    });
});

describe('agendamento.service.criarLote', () => {
    const loteBase = {
        id: 'lote-1',
        clienteId: clienteBase.id,
        servicoId: servicoBase.id,
        pacoteClienteId: null,
        criadoEm: new Date('2026-07-20T00:00:00Z'),
        cliente: clienteBase,
        servico: servicoBase,
    };

    it('usa o mínimo configurado ao criar lote comum', async () => {
        const servicoComPreco = {
            ...servicoBase,
            preco: new Prisma.Decimal('45.00'),
        };
        vi.mocked(servicoRepository.buscarPorId).mockResolvedValue(
            servicoComPreco as never,
        );
        vi.stubEnv('MIN_ANTECEDENCIA_MINUTOS', '15');
        vi.mocked(loteAgendamentoRepository.criar).mockResolvedValue(
            loteBase as never,
        );
        vi.mocked(agendamentoRepository.criar).mockResolvedValue({
            ...agendamentoAtual,
            dataHoraInicio: new Date('2026-07-20T09:15:00-03:00'),
            dataHoraFim: new Date('2026-07-20T09:45:00-03:00'),
        } as never);

        const resultado = await agendamentoService.criarLote({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            slots: [{ data: '2026-07-20', horario: '09:15' }],
        });

        expect(resultado.criados).toHaveLength(1);
        expect(resultado.falhados).toEqual([]);
        expect(agendamentoRepository.criar).toHaveBeenCalledWith(
            expect.objectContaining({
                precoUnitario: servicoComPreco.preco,
                origem: OrigemAgendamento.PAINEL,
            }),
        );
    });

    it('cria parcialmente quando há conflito no meio do lote', async () => {
        vi.mocked(loteAgendamentoRepository.criar).mockResolvedValue(
            loteBase as never,
        );

        // 1º slot livre, 2º slot com conflito, 3º slot livre novamente
        vi.mocked(agendamentoRepository.buscarConflito)
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({ ...agendamentoAtual } as never)
            .mockResolvedValueOnce(null);

        vi.mocked(agendamentoRepository.criar).mockImplementation(
            async (data) =>
                ({
                    ...agendamentoAtual,
                    id: `agendamento-${data.dataHoraInicio.toISOString()}`,
                    dataHoraInicio: data.dataHoraInicio,
                    dataHoraFim: data.dataHoraFim,
                    loteId: data.loteId ?? null,
                }) as never,
        );

        const resultado = await agendamentoService.criarLote({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            slots: [
                { data: '2026-07-21', horario: '10:00' },
                { data: '2026-07-21', horario: '11:00' },
                { data: '2026-07-21', horario: '12:30' },
            ],
        });

        expect(resultado.loteId).toBe('lote-1');
        expect(resultado.criados).toHaveLength(2);
        expect(resultado.falhados).toHaveLength(1);
        expect(resultado.falhados[0]).toMatchObject({
            data: '2026-07-21',
            horario: '11:00',
            motivo: 'Já existe um agendamento nesse horário.',
        });
        expect(agendamentoRepository.criar).toHaveBeenCalledTimes(2);
    });

    it('revalida disponibilidade no momento da inserção (corrida com a simulação)', async () => {
        vi.mocked(loteAgendamentoRepository.criar).mockResolvedValue(
            loteBase as never,
        );

        // Simulação (que não é chamada aqui) teria dado livre, mas na
        // inserção outro processo já ocupou o horário nesse meio-tempo.
        vi.mocked(agendamentoRepository.buscarConflito).mockResolvedValueOnce({
            ...agendamentoAtual,
        } as never);

        const resultado = await agendamentoService.criarLote({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            slots: [{ data: '2026-07-21', horario: '10:00' }],
        });

        expect(resultado.criados).toHaveLength(0);
        expect(resultado.falhados).toHaveLength(1);
        expect(resultado.falhados[0].motivo).toBe(
            'Já existe um agendamento nesse horário.',
        );
        expect(agendamentoRepository.criar).not.toHaveBeenCalled();
    });

    it('preserva criação parcial com pacoteClienteId existente', async () => {
        vi.mocked(pacoteClienteRepository.buscarPorId).mockResolvedValue({
            id: 'pacote-cliente-1',
            status: 'ATIVO',
            pacote: { servicos: [{ servicoId: servicoBase.id }] },
            servicos: [
                {
                    servicoId: servicoBase.id,
                    quantidadeTotal: 3,
                    usosAnteriores: 0,
                    quantidadeRestante: 3,
                },
            ],
        } as never);
        vi.mocked(loteAgendamentoRepository.criar).mockResolvedValue({
            ...loteBase,
            pacoteClienteId: 'pacote-cliente-1',
        } as never);
        vi.mocked(
            agendamentoRepository.criarComNumeroNoPacote,
        ).mockResolvedValue({
            ...agendamentoAtual,
            pacoteClienteId: 'pacote-cliente-1',
        } as never);

        const resultado = await agendamentoService.criarLote({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            pacoteClienteId: 'pacote-cliente-1',
            slots: [
                { data: '2026-07-21', horario: '10:00' },
                { data: '2026-07-21', horario: '11:00' },
            ],
        });

        expect(resultado.criados).toHaveLength(2);
        expect(resultado.falhados).toEqual([]);
        expect(
            agendamentoRepository.criarComNumeroNoPacote,
        ).toHaveBeenCalledTimes(2);
        expect(pacoteClienteRepository.transacionar).not.toHaveBeenCalled();
    });
});

function slotsQuinzenais(quantidade: number) {
    return Array.from({ length: quantidade }, (_, indice) => ({
        data: new Date(Date.UTC(2026, 6, 21 + indice * 14))
            .toISOString()
            .slice(0, 10),
        horario: '17:00',
    }));
}

describe('agendamento.service.simularLote', () => {
    it('rejeita pacote arquivado sem ciclo ativo e sem persistir', async () => {
        transacaoMock.pacote.findUnique.mockResolvedValue({
            id: 'pacote-1',
            arquivadoEm: new Date('2026-07-01T00:00:00Z'),
            servicos: [{ servicoId: servicoBase.id, quantidadeTotal: 3 }],
        } as never);

        await expect(
            agendamentoService.simularLote({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                pacoteId: 'pacote-1',
                origem: 'PAINEL',
                slots: [{ data: '2026-07-21', horario: '10:00' }],
            }),
        ).rejects.toMatchObject({
            statusCode: 409,
            details: { code: 'PACOTE_ARQUIVADO' },
        });
        expect(pacoteClienteRepository.criarNaTransacao).not.toHaveBeenCalled();
        expect(loteAgendamentoRepository.criar).not.toHaveBeenCalled();
        expect(agendamentoRepository.criar).not.toHaveBeenCalled();
        expect(
            agendamentoRepository.criarComNumeroNoPacoteNaTransacao,
        ).not.toHaveBeenCalled();
    });

    it('usa o mínimo configurado ao simular lote', async () => {
        vi.stubEnv('MIN_ANTECEDENCIA_MINUTOS', '15');

        const resultado = await agendamentoService.simularLote({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            slots: [{ data: '2026-07-20', horario: '09:15' }],
        });

        expect(resultado.disponiveis).toEqual([
            { data: '2026-07-20', horario: '09:15' },
        ]);
        expect(resultado.conflitos).toEqual([]);
    });

    it('transforma slots além das vagas do pacote em conflitos', async () => {
        vi.mocked(pacoteClienteRepository.buscarPorId).mockResolvedValue({
            id: 'pacote-cliente-1',
            status: 'ATIVO',
            pacote: { servicos: [{ servicoId: servicoBase.id }] },
            servicos: [
                {
                    servicoId: servicoBase.id,
                    quantidadeTotal: 4,
                    usosAnteriores: 1,
                    quantidadeRestante: 3,
                },
            ],
        } as never);
        vi.mocked(
            agendamentoRepository.contarNaoCanceladosPorPacoteEServico,
        ).mockResolvedValue(2);

        const resultado = await agendamentoService.simularLote({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            pacoteClienteId: 'pacote-cliente-1',
            slots: [
                { data: '2026-07-21', horario: '10:00' },
                { data: '2026-07-21', horario: '11:00' },
            ],
        });

        expect(resultado.disponiveis).toHaveLength(1);
        expect(resultado.conflitos).toMatchObject([
            {
                data: '2026-07-21',
                horario: '11:00',
                motivo: 'Todos os 3 usos restantes deste serviço no pacote já estão agendados ou concluídos.',
            },
        ]);
    });

    it('retorna slots disponíveis e conflitos sem persistir nada', async () => {
        vi.mocked(
            agendamentoRepository.listarOcupacaoNosIntervalos,
        ).mockResolvedValue([
            {
                clienteId: 'outro-cliente',
                dataHoraInicio: new Date('2026-07-21T11:15:00-03:00'),
                dataHoraFim: new Date('2026-07-21T11:45:00-03:00'),
            },
        ]);

        const resultado = await agendamentoService.simularLote({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            slots: [
                { data: '2026-07-21', horario: '10:00' },
                { data: '2026-07-21', horario: '11:00' },
            ],
        });

        expect(resultado.disponiveis).toEqual([
            { data: '2026-07-21', horario: '10:00' },
        ]);
        expect(resultado.conflitos).toHaveLength(1);
        expect(resultado.conflitos[0]).toEqual({
            data: '2026-07-21',
            horario: '11:00',
            motivo: 'Já existe um agendamento nesse horário.',
        });
        expect(agendamentoRepository.criar).not.toHaveBeenCalled();
        expect(loteAgendamentoRepository.criar).not.toHaveBeenCalled();
    });

    it.each([1, 13, 20])(
        'simula %i horários com número fixo de consultas, sem transação nem lock',
        async (quantidade) => {
            const resultado = await agendamentoService.simularLote({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                slots: slotsQuinzenais(quantidade),
            });

            expect(resultado.disponiveis).toHaveLength(quantidade);
            expect(resultado.conflitos).toEqual([]);
            expect(
                horarioFuncionamentoRepository.listarTodos,
            ).toHaveBeenCalledOnce();
            expect(bloqueioRepository.listarTodos).toHaveBeenCalledOnce();
            expect(
                agendamentoRepository.listarOcupacaoNosIntervalos,
            ).toHaveBeenCalledOnce();
            expect(agendamentoRepository.buscarConflito).not.toHaveBeenCalled();
            expect(bloqueioRepository.buscarConflito).not.toHaveBeenCalled();
            expect(pacoteClienteRepository.transacionar).not.toHaveBeenCalled();
            expect(
                agendamentoRepository.bloquearDiasAgendaNaTransacao,
            ).not.toHaveBeenCalled();
        },
    );

    it('detecta horários do próprio lote que se sobrepõem', async () => {
        const resultado = await agendamentoService.simularLote({
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            slots: [
                { data: '2026-07-21', horario: '10:00' },
                { data: '2026-07-21', horario: '10:15' },
                { data: '2026-07-21', horario: '10:30' },
            ],
        });

        expect(resultado.disponiveis.map(({ horario }) => horario)).toEqual([
            '10:00',
            '10:30',
        ]);
        expect(resultado.conflitos).toMatchObject([{ horario: '10:15' }]);
    });

    it('registra a causa e devolve erro do lote quando a leitura falha', async () => {
        const erro = new Error('banco indisponível');
        vi.mocked(
            agendamentoRepository.listarOcupacaoNosIntervalos,
        ).mockRejectedValueOnce(erro);
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});

        try {
            await expect(
                agendamentoService.simularLote({
                    clienteId: clienteBase.id,
                    servicoId: servicoBase.id,
                    slots: slotsQuinzenais(1),
                }),
            ).rejects.toMatchObject({
                statusCode: 500,
                message: 'Erro ao simular lote de agendamentos.',
            });
            expect(log).toHaveBeenCalledWith(expect.any(String), erro);
        } finally {
            log.mockRestore();
        }
    });
});

describe('agendamento.service lote com pacoteId', () => {
    const pacoteCatalogo = (
        quantidadeTotal = 3,
        pacoteServicoId = servicoBase.id,
    ) => ({
        id: 'pacote-1',
        arquivadoEm: null,
        servicos: [{ servicoId: pacoteServicoId, quantidadeTotal }],
    });

    const pacoteClienteAtivo = (pacoteId = 'pacote-1') => ({
        id: 'pacote-cliente-1',
        pacoteId,
        status: 'ATIVO',
        pacote: {
            arquivadoEm: new Date('2026-07-01T00:00:00Z'),
            servicos: [{ servicoId: servicoBase.id, quantidadeTotal: 3 }],
        },
        servicos: [
            {
                servicoId: servicoBase.id,
                quantidadeTotal: 3,
                usosAnteriores: 0,
                quantidadeRestante: 3,
            },
        ],
    });

    const payloadComCatalogo = {
        clienteId: clienteBase.id,
        servicoId: servicoBase.id,
        pacoteId: 'pacote-1',
        origem: 'PAINEL' as const,
        slots: [{ data: '2026-07-21', horario: '10:00' }],
    };

    it('aceita slot de pacote de catálogo no limite configurado de 15 minutos', async () => {
        const servicoComPreco = {
            ...servicoBase,
            preco: new Prisma.Decimal('45.00'),
        };
        transacaoMock.servico.findUnique.mockResolvedValue(
            servicoComPreco as never,
        );
        vi.stubEnv('MIN_ANTECEDENCIA_MINUTOS', '15');
        transacaoMock.pacote.findUnique.mockResolvedValue({
            ...pacoteCatalogo(),
            arquivadoEm: null,
        } as never);
        vi.mocked(pacoteClienteRepository.criarNaTransacao).mockResolvedValue({
            id: 'pacote-cliente-novo',
        } as never);
        vi.mocked(loteAgendamentoRepository.criar).mockResolvedValue({
            id: 'lote-1',
        } as never);

        const resultado = await agendamentoService.criarLote({
            ...payloadComCatalogo,
            slots: [{ data: '2026-07-20', horario: '09:15' }],
        });

        expect(resultado.criados).toHaveLength(1);
        expect(resultado.falhados).toEqual([]);
        expect(
            agendamentoRepository.criarLoteComNumerosNoPacoteNaTransacao,
        ).toHaveBeenCalledWith(
            transacaoMock,
            [
                expect.objectContaining({
                    precoUnitario: servicoComPreco.preco,
                    origem: OrigemAgendamento.PAINEL,
                }),
            ],
            expect.any(String),
            servicoBase.id,
        );
    });

    it('rejeita pacoteId e pacoteClienteId no serviço', async () => {
        const payload = {
            ...payloadComCatalogo,
            pacoteClienteId: 'pacote-cliente-1',
        };

        await expect(
            agendamentoService.simularLote(payload),
        ).rejects.toMatchObject({
            statusCode: 400,
            message: 'Informe pacoteId ou pacoteClienteId, não ambos.',
        });
        await expect(
            agendamentoService.criarLote(payload),
        ).rejects.toMatchObject({
            statusCode: 400,
        });
    });

    it('rejeita mais de 20 slots na simulação e criação', async () => {
        const slots = Array.from({ length: 21 }, (_, index) => ({
            data: '2026-07-21',
            horario: `${String(9 + index).padStart(2, '0')}:00`,
        }));

        await expect(
            agendamentoService.simularLote({ ...payloadComCatalogo, slots }),
        ).rejects.toMatchObject({
            statusCode: 400,
            message: expect.stringContaining('20'),
        });
        await expect(
            agendamentoService.criarLote({ ...payloadComCatalogo, slots }),
        ).rejects.toMatchObject({
            statusCode: 400,
            message: expect.stringContaining('20'),
        });
        expect(pacoteClienteRepository.transacionar).not.toHaveBeenCalled();
    });

    it('transforma excesso da capacidade de catálogo em conflito na simulação', async () => {
        transacaoMock.pacote.findUnique.mockResolvedValue({
            ...pacoteCatalogo(1),
            arquivadoEm: null,
        } as never);

        const resultado = await agendamentoService.simularLote({
            ...payloadComCatalogo,
            slots: [
                { data: '2026-07-21', horario: '10:00' },
                { data: '2026-07-21', horario: '11:00' },
            ],
        });

        expect(resultado.disponiveis).toHaveLength(1);
        expect(resultado.conflitos).toMatchObject([
            {
                data: '2026-07-21',
                horario: '11:00',
                motivo: expect.stringContaining('Todos os 1 usos restantes'),
            },
        ]);
        expect(pacoteClienteRepository.criarNaTransacao).not.toHaveBeenCalled();
    });

    it('rejeita criação quando slots excedem capacidade restante', async () => {
        transacaoMock.pacote.findUnique.mockResolvedValue({
            ...pacoteCatalogo(1),
            arquivadoEm: null,
        } as never);
        vi.mocked(pacoteClienteRepository.criarNaTransacao).mockResolvedValue({
            id: 'pacote-cliente-novo',
        } as never);

        await expect(
            agendamentoService.criarLote({
                ...payloadComCatalogo,
                slots: [
                    { data: '2026-07-21', horario: '10:00' },
                    { data: '2026-07-21', horario: '11:00' },
                ],
            }),
        ).rejects.toMatchObject({
            statusCode: 400,
            message: expect.stringContaining('capacidade restante'),
        });
        expect(pacoteClienteRepository.criarNaTransacao).toHaveBeenCalledOnce();
        expect(loteAgendamentoRepository.criar).not.toHaveBeenCalled();
    });

    it('rejeita serviço fora do pacote', async () => {
        transacaoMock.pacote.findUnique.mockResolvedValue({
            ...pacoteCatalogo(3, 'outro-servico'),
            arquivadoEm: null,
        } as never);

        await expect(
            agendamentoService.criarLote(payloadComCatalogo),
        ).rejects.toMatchObject({
            statusCode: 400,
            message: 'Este serviço não está incluso no pacote selecionado.',
        });
        expect(pacoteClienteRepository.criarNaTransacao).not.toHaveBeenCalled();
    });

    it('rejeita lote de catálogo arquivado sem criar ciclo', async () => {
        vi.mocked(
            pacoteRepository.bloquearParaCriacaoNaTransacao,
        ).mockResolvedValue({
            id: 'pacote-1',
            arquivadoEm: new Date('2026-07-01T00:00:00Z'),
        });

        await expect(
            agendamentoService.criarLote(payloadComCatalogo),
        ).rejects.toMatchObject({
            statusCode: 409,
            details: { code: 'PACOTE_ARQUIVADO' },
        });
        expect(pacoteClienteRepository.criarNaTransacao).not.toHaveBeenCalled();
        expect(loteAgendamentoRepository.criar).not.toHaveBeenCalled();
    });

    it('rejeita pacote ativo divergente', async () => {
        vi.mocked(
            pacoteClienteRepository.buscarAtivoPorClienteId,
        ).mockResolvedValue(pacoteClienteAtivo('pacote-outro') as never);

        await expect(
            agendamentoService.criarLote(payloadComCatalogo),
        ).rejects.toMatchObject({
            statusCode: 409,
            message:
                'Cliente já possui pacote ativo diferente do pacote selecionado.',
        });
        expect(transacaoMock.pacote.findUnique).not.toHaveBeenCalled();
    });

    it('reutiliza pacote ativo igual e retorna pacoteClienteId', async () => {
        vi.mocked(
            pacoteClienteRepository.buscarAtivoPorClienteId,
        ).mockResolvedValue(pacoteClienteAtivo() as never);
        vi.mocked(loteAgendamentoRepository.criar).mockResolvedValue({
            id: 'lote-1',
        } as never);

        const resultado =
            await agendamentoService.criarLote(payloadComCatalogo);

        expect(resultado).toMatchObject({
            loteId: 'lote-1',
            pacoteClienteId: 'pacote-cliente-1',
            falhados: [],
        });
        expect(pacoteClienteRepository.criarNaTransacao).not.toHaveBeenCalled();
        expect(
            pacoteRepository.bloquearParaCriacaoNaTransacao,
        ).not.toHaveBeenCalled();
        expect(loteAgendamentoRepository.criar).toHaveBeenCalledWith(
            expect.objectContaining({ pacoteClienteId: 'pacote-cliente-1' }),
            transacaoMock,
        );
    });

    it('rejeita origem diferente de PAINEL', async () => {
        await expect(
            agendamentoService.criarLote({
                ...payloadComCatalogo,
                origem: 'GEMINI',
            }),
        ).rejects.toMatchObject({ statusCode: 403 });
        expect(pacoteClienteRepository.transacionar).not.toHaveBeenCalled();
    });

    it('retorna 409 com slot e motivo após conflito transacional', async () => {
        transacaoMock.pacote.findUnique.mockResolvedValue(pacoteCatalogo(2));
        vi.mocked(pacoteClienteRepository.criarNaTransacao).mockResolvedValue({
            id: 'pacote-cliente-novo',
        } as never);
        vi.mocked(loteAgendamentoRepository.criar).mockResolvedValue({
            id: 'lote-1',
        } as never);
        vi.mocked(
            agendamentoRepository.listarOcupacaoNosIntervalos,
        ).mockResolvedValue([
            {
                clienteId: clienteBase.id,
                dataHoraInicio: new Date('2026-07-21T10:00:00-03:00'),
                dataHoraFim: new Date('2026-07-21T10:30:00-03:00'),
            },
        ]);

        await expect(
            agendamentoService.criarLote(payloadComCatalogo),
        ).rejects.toMatchObject({
            statusCode: 409,
            message: 'Você já tem agendamento nesse horário.',
            details: {
                slot: { data: '2026-07-21', horario: '10:00' },
                motivo: 'conflito_horario',
            },
        });
        expect(
            agendamentoRepository.criarLoteComNumerosNoPacoteNaTransacao,
        ).not.toHaveBeenCalled();
    });

    it.each([13, 20])(
        'cria %i horários com uma leitura de ocupação e uma inserção',
        async (quantidade) => {
            vi.mocked(
                pacoteClienteRepository.buscarAtivoPorClienteId,
            ).mockResolvedValue(null);
            transacaoMock.servico.findUnique.mockResolvedValue(servicoBase);
            transacaoMock.pacote.findUnique.mockResolvedValue(
                pacoteCatalogo(20),
            );
            vi.mocked(
                pacoteClienteRepository.criarNaTransacao,
            ).mockResolvedValue({ id: 'pacote-cliente-novo' } as never);
            vi.mocked(loteAgendamentoRepository.criar).mockResolvedValue({
                id: 'lote-1',
            } as never);
            const slots = slotsQuinzenais(quantidade);

            const resultado = await agendamentoService.criarLote({
                ...payloadComCatalogo,
                slots,
            });

            expect(
                resultado.criados.map(({ data, horario }) => ({
                    data,
                    horario,
                })),
            ).toEqual(slots);
            expect(
                agendamentoRepository.listarOcupacaoNosIntervalos,
            ).toHaveBeenCalledExactlyOnceWith(expect.any(Array), transacaoMock);
            expect(
                agendamentoRepository.criarLoteComNumerosNoPacoteNaTransacao,
            ).toHaveBeenCalledOnce();
            expect(
                agendamentoRepository.validarSobreposicaoNaTransacao,
            ).not.toHaveBeenCalled();
        },
    );
});

describe('agendamento.service.cancelar com aplicarParaLote', () => {
    it('propaga cancelamento para agendamentos editáveis do lote, excluindo concluídos/cancelados', async () => {
        const alvo = {
            ...agendamentoAtual,
            id: 'agendamento-1',
            loteId: 'lote-1',
        };
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue(
            alvo as never,
        );
        vi.mocked(agendamentoRepository.cancelar).mockResolvedValue({
            ...alvo,
            status: StatusAgendamento.CANCELADO,
        } as never);
        vi.mocked(
            agendamentoRepository.listarSiblingsEditaveisDoLote,
        ).mockResolvedValue([
            { ...agendamentoAtual, id: 'agendamento-2', loteId: 'lote-1' },
            { ...agendamentoAtual, id: 'agendamento-3', loteId: 'lote-1' },
        ] as never);

        const resultado = await agendamentoService.cancelar(
            'agendamento-1',
            false,
            true,
        );

        expect(
            agendamentoRepository.listarSiblingsEditaveisDoLote,
        ).toHaveBeenCalledWith('lote-1', 'agendamento-1');
        expect(agendamentoRepository.cancelar).toHaveBeenCalledTimes(3);
        expect(resultado.agendamentosAfetados).toEqual([
            'agendamento-2',
            'agendamento-3',
        ]);
    });

    it('não propaga quando aplicarParaLote é falso', async () => {
        const alvo = {
            ...agendamentoAtual,
            id: 'agendamento-1',
            loteId: 'lote-1',
        };
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue(
            alvo as never,
        );
        vi.mocked(agendamentoRepository.cancelar).mockResolvedValue({
            ...alvo,
            status: StatusAgendamento.CANCELADO,
        } as never);

        const resultado = await agendamentoService.cancelar('agendamento-1');

        expect(
            agendamentoRepository.listarSiblingsEditaveisDoLote,
        ).not.toHaveBeenCalled();
        expect(agendamentoRepository.cancelar).toHaveBeenCalledTimes(1);
        expect(resultado.agendamentosAfetados).toEqual([]);
    });

    it('reagendamento de horário (atualizar) nunca propaga para o lote', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue({
            ...agendamentoAtual,
            loteId: 'lote-1',
        } as never);
        vi.mocked(agendamentoRepository.atualizar).mockResolvedValue({
            ...agendamentoAtual,
            loteId: 'lote-1',
            dataHoraInicio: new Date('2026-07-20T11:00:00-03:00'),
            dataHoraFim: new Date('2026-07-20T11:30:00-03:00'),
        } as never);

        await agendamentoService.atualizar('agendamento-1', {
            clienteId: clienteBase.id,
            servicoId: servicoBase.id,
            dataHoraInicio: '2026-07-20T11:00:00-03:00',
            status: StatusAgendamento.AGENDADO,
        });

        expect(
            agendamentoRepository.listarSiblingsEditaveisDoLote,
        ).not.toHaveBeenCalled();
    });
});

describe('agendamento.service com serviço adicional', () => {
    const principal = {
        ...servicoBase,
        preco: new Prisma.Decimal(45),
        aceitaAdicional: true,
    };
    const adicional = {
        ...servicoBase,
        id: 'sobrancelha',
        nome: 'Sobrancelha',
        duracaoMinutos: 15,
        preco: new Prisma.Decimal(15),
        ehAdicional: true,
    };
    const comAdicional = {
        ...agendamentoAtual,
        servico: principal,
        servicoAdicionalId: adicional.id,
        servicoAdicional: adicional,
    };
    const edicao = {
        clienteId: clienteBase.id,
        servicoId: principal.id,
        dataHoraInicio: '2026-07-20T11:00:00-03:00',
        status: StatusAgendamento.AGENDADO,
        origem: 'PAINEL' as const,
    };

    beforeEach(() => {
        vi.mocked(servicoRepository.buscarPorId).mockImplementation(
            async (id) =>
                (id === adicional.id ? adicional : principal) as never,
        );
        vi.mocked(agendamentoRepository.criar).mockResolvedValue(
            comAdicional as never,
        );
    });

    it('cria com a duração do principal e o preço somado', async () => {
        await agendamentoService.criar({
            clienteId: clienteBase.id,
            servicoId: principal.id,
            servicoAdicionalId: adicional.id,
            dataHoraInicio: '2026-07-20T10:00:00-03:00',
        });

        const [dados] = vi.mocked(agendamentoRepository.criar).mock.lastCall!;
        expect(dados.servicoId).toBe(principal.id);
        expect(dados.servicoAdicionalId).toBe(adicional.id);
        expect(dados.precoUnitario?.toFixed(2)).toBe('60.00');
        expect(
            dados.dataHoraFim.getTime() - dados.dataHoraInicio.getTime(),
        ).toBe(30 * 60_000);
    });

    it('recusa adicional quando o principal não aceita', async () => {
        vi.mocked(servicoRepository.buscarPorId).mockImplementation(
            async (id) =>
                (id === adicional.id ? adicional : servicoBase) as never,
        );

        await expect(
            agendamentoService.criar({
                clienteId: clienteBase.id,
                servicoId: servicoBase.id,
                servicoAdicionalId: adicional.id,
                dataHoraInicio: '2026-07-20T10:00:00-03:00',
            }),
        ).rejects.toThrow('Este serviço não aceita adicional.');
        expect(agendamentoRepository.criar).not.toHaveBeenCalled();
    });

    it('mantém o adicional quando a edição não o informa', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue(
            comAdicional as never,
        );

        await agendamentoService.atualizar('agendamento-1', edicao);

        const [, dados] = vi.mocked(agendamentoRepository.atualizar).mock
            .lastCall!;
        expect(dados).not.toHaveProperty('servicoAdicionalId');
        expect(dados).not.toHaveProperty('precoUnitario');
    });

    it('remove o adicional com null e recalcula o preço', async () => {
        vi.mocked(agendamentoRepository.buscarPorId).mockResolvedValue(
            comAdicional as never,
        );

        await agendamentoService.atualizar('agendamento-1', {
            ...edicao,
            servicoAdicionalId: null,
        });

        const [, dados] = vi.mocked(agendamentoRepository.atualizar).mock
            .lastCall!;
        expect(dados.servicoAdicionalId).toBeNull();
        expect(dados.precoUnitario?.toFixed(2)).toBe('45.00');
    });
});
