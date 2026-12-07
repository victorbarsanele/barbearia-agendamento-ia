import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../repositories/agendamento.repository', () => ({
    buscarConflito: vi.fn().mockResolvedValue(null),
    listarAgendamentosAtivosNaJanela: vi.fn().mockResolvedValue([]),
    isViolacaoDeSobreposicao: vi.fn().mockReturnValue(false),
    criar: vi.fn().mockImplementation(async (data) => ({
        id: 'agendamento-1',
        ...data,
        status: 'AGENDADO',
        cliente: { nome: 'Cliente' },
        servico: { nome: 'Corte', duracaoMinutos: 60 },
    })),
}));
vi.mock('../repositories/bloqueio.repository', () => ({
    buscarConflito: vi.fn().mockResolvedValue(null),
    listarTodos: vi.fn().mockResolvedValue([]),
}));
vi.mock('../repositories/cliente.repository', () => ({
    buscarPorId: vi.fn().mockResolvedValue({
        id: 'cliente-1',
        nome: 'Cliente',
        telefone: '5511999999999',
    }),
    buscarPorTelefone: vi.fn().mockResolvedValue(null),
    listarTodos: vi.fn().mockResolvedValue([]),
    criar: vi.fn().mockResolvedValue({
        id: 'cliente-1',
        nome: 'Cliente',
        telefone: '5511999999999',
    }),
}));
vi.mock('../repositories/horarioFuncionamento.repository', () => ({
    listarTodos: vi.fn().mockResolvedValue([
        {
            diaSemana: 6,
            horaAberturaMinutos: 480,
            horaFechamentoMinutos: 1020,
            almocoInicioMinutos: null,
            almocoFimMinutos: null,
            limiteExtensaoMinutos: null,
            ultimoInicioExtensaoMinutos: null,
        },
    ]),
}));
vi.mock('../repositories/pacoteCliente.repository', () => ({
    buscarPorId: vi.fn(),
}));
vi.mock('../repositories/pacote.repository', () => ({
    listarLiberadosParaGemini: vi.fn().mockResolvedValue([]),
}));
vi.mock('../repositories/loteAgendamento.repository', () => ({}));
vi.mock('../repositories/servico.repository', () => ({
    buscarPorId: vi.fn().mockResolvedValue({
        id: 'servico-1',
        nome: 'Corte',
        duracaoMinutos: 60,
        permiteExtensaoFechamento: false,
    }),
    listarTodos: vi.fn().mockResolvedValue([
        {
            id: 'servico-1',
            nome: 'Corte',
            duracaoMinutos: 60,
            permiteExtensaoFechamento: false,
        },
    ]),
}));
vi.mock('../repositories/escalation-state.repository', () => ({
    getEscalationStateRepository: () => ({
        obter: vi.fn().mockResolvedValue(null),
    }),
}));

import { InMemoryPendingAgendamentoRepository } from '../repositories/pending-agendamento.repository';
import { AppError } from '../lib/app-error';
import * as agendamentoRepository from '../repositories/agendamento.repository';
import * as bloqueioRepository from '../repositories/bloqueio.repository';
import * as horarioFuncionamentoRepository from '../repositories/horarioFuncionamento.repository';
import * as servicoRepository from '../repositories/servico.repository';
import * as agendamentoService from './agendamento.service';
import { __testables } from './gemini.service';

const DIA_FIXTURE = '2026-10-24';

interface AgendamentoFixture {
    status: 'AGENDADO';
    dataHoraInicio: Date;
    dataHoraFim: Date;
}

interface BloqueioFixture {
    id: string;
    dataHoraInicio: Date;
    dataHoraFim: Date;
    motivo: string;
    escopo: 'TODOS';
    recorrencia: 'PONTUAL';
    diaSemana: null;
    horaInicioMinutos: null;
    horaFimMinutos: null;
    createdAt: Date;
}

function criarAgendamentoFixture(
    inicio: string,
    fim: string,
): AgendamentoFixture {
    return {
        status: 'AGENDADO',
        dataHoraInicio: new Date(`${DIA_FIXTURE}T${inicio}:00-03:00`),
        dataHoraFim: new Date(`${DIA_FIXTURE}T${fim}:00-03:00`),
    };
}

function criarBloqueioFixture(inicio: string, fim: string): BloqueioFixture {
    return {
        id: 'bloqueio-fixture',
        dataHoraInicio: new Date(`${DIA_FIXTURE}T${inicio}:00-03:00`),
        dataHoraFim: new Date(`${DIA_FIXTURE}T${fim}:00-03:00`),
        motivo: 'Manutenção',
        escopo: 'TODOS',
        recorrencia: 'PONTUAL',
        diaSemana: null,
        horaInicioMinutos: null,
        horaFimMinutos: null,
        createdAt: new Date('2026-10-20T00:00:00Z'),
    };
}

function configurarDisponibilidadeFixture(
    options: {
        snapshotAgendamentos?: AgendamentoFixture[];
        agendamentosNoValidador?: AgendamentoFixture[];
        bloqueios?: BloqueioFixture[];
        duracaoMinutos?: number;
        almoco?: [number, number] | null;
    } = {},
): void {
    const snapshotAgendamentos = options.snapshotAgendamentos ?? [];
    const agendamentosNoValidador =
        options.agendamentosNoValidador ?? snapshotAgendamentos;
    const bloqueios = options.bloqueios ?? [];
    const almoco = options.almoco ?? null;

    vi.mocked(
        agendamentoRepository.listarAgendamentosAtivosNaJanela,
    ).mockResolvedValue(snapshotAgendamentos as never);
    vi.mocked(agendamentoRepository.buscarConflito).mockImplementation(
        async (params) => {
            const conflito = agendamentosNoValidador.find(
                (agendamento) =>
                    agendamento.dataHoraInicio < params.dataHoraFim &&
                    agendamento.dataHoraFim > params.dataHoraInicio,
            );
            return conflito
                ? ({ ...conflito, clienteId: 'cliente-1' } as never)
                : null;
        },
    );
    vi.mocked(bloqueioRepository.listarTodos).mockResolvedValue(
        bloqueios as never,
    );
    vi.mocked(bloqueioRepository.buscarConflito).mockImplementation(
        async (inicio, fim) =>
            (bloqueios.find(
                (bloqueio) =>
                    bloqueio.dataHoraInicio < fim &&
                    bloqueio.dataHoraFim > inicio,
            ) as never) ?? null,
    );
    vi.mocked(horarioFuncionamentoRepository.listarTodos).mockResolvedValue([
        {
            diaSemana: 6,
            horaAberturaMinutos: 480,
            horaFechamentoMinutos: 1020,
            almocoInicioMinutos: almoco?.[0] ?? null,
            almocoFimMinutos: almoco?.[1] ?? null,
            limiteExtensaoMinutos: null,
            ultimoInicioExtensaoMinutos: null,
        },
    ] as never);
    vi.mocked(servicoRepository.buscarPorId).mockResolvedValue({
        id: 'servico-1',
        nome: 'Corte',
        duracaoMinutos: options.duracaoMinutos ?? 60,
        permiteExtensaoFechamento: false,
    } as never);
}

describe('regressão de timezone na confirmação', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-10-20T12:00:00Z'));
        configurarDisponibilidadeFixture();
        __testables.setPendingAgendamentoRepository(
            new InMemoryPendingAgendamentoRepository(),
        );
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it('confirma 15:00 de Brasília sem alterar instante no argumento de criar', async () => {
        const repository = new InMemoryPendingAgendamentoRepository();
        __testables.setPendingAgendamentoRepository(repository);
        const preparado = await __testables.prepararAgendamentoTool(
            '5511999999999',
            'prepare-1',
            {
                nomeCliente: 'João Silva',
                servicoId: 'servico-1',
                dataHoraInicio: '2026-10-24T15:00:00-03:00',
            },
            ['João Silva'],
        );
        expect(preparado.sucesso).toBe(true);
        await repository.marcarResumoEnviado(
            '5511999999999',
            'prepare-1',
            new Date(),
        );

        const criar = vi.spyOn(agendamentoService, 'criar').mockResolvedValue({
            id: 'agendamento-1',
            cliente: { nome: 'Cliente' },
            servico: { nome: 'Corte' },
            dataHoraInicio: new Date('2026-10-24T18:00:00.000Z'),
            status: 'AGENDADO',
        } as never);

        const confirmado = await __testables.confirmarAgendamentoTool(
            '5511999999999',
            'confirm-1',
        );

        expect(confirmado.sucesso).toBe(true);
        const dataHoraPassada = criar.mock.calls[0][0].dataHoraInicio;
        expect(dataHoraPassada).toBe('2026-10-24T15:00:00-03:00');
        expect(new Date(dataHoraPassada).toISOString()).toBe(
            '2026-10-24T18:00:00.000Z',
        );
    });

    it.each([
        ['08:00', true],
        ['15:00', true],
        ['16:00', true],
        ['17:00', false],
        ['18:00', false],
    ])(
        'validação real de funcionamento para sábado às %s (esperado: %s)',
        async (hora, permitido) => {
            const dataHora = `2026-10-24T${hora}:00-03:00`;
            const validation = agendamentoService.validarDisponibilidade(
                dataHora,
                60,
                false,
                false,
                'GEMINI',
                'cliente-1',
            );
            if (permitido) {
                await expect(validation).resolves.toBeDefined();
            } else {
                await expect(validation).rejects.toMatchObject({
                    statusCode: 422,
                });
            }
        },
    );

    it('accepts a free slot ending exactly when the next appointment starts', async () => {
        const nextAppointment = criarAgendamentoFixture('15:00', '16:00');
        configurarDisponibilidadeFixture({
            snapshotAgendamentos: [nextAppointment],
        });
        const validarDisponibilidade = vi.spyOn(
            agendamentoService,
            'validarDisponibilidade',
        );

        const resultado = await __testables.revalidarHorarioInterativo(
            'servico-1',
            DIA_FIXTURE,
            '14:00',
        );

        expect(resultado).toMatchObject({
            resultadoValidacao: 'disponivel',
            horarioDisponivel: true,
        });
        expect(validarDisponibilidade).toHaveBeenCalledWith(
            `${DIA_FIXTURE}T14:00:00-03:00`,
            60,
            false,
            false,
            'GEMINI',
        );
    });

    it('rejects a newly conflicting appointment as a conflict', async () => {
        const conflictingAppointment = criarAgendamentoFixture(
            '14:30',
            '15:00',
        );
        configurarDisponibilidadeFixture({
            snapshotAgendamentos: [],
            agendamentosNoValidador: [conflictingAppointment],
        });
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});

        const resultado = await __testables.revalidarHorarioInterativo(
            'servico-1',
            DIA_FIXTURE,
            '14:00',
        );

        expect(resultado).toMatchObject({
            resultadoValidacao: 'indisponivel',
            horarioDisponivel: false,
            motivo: 'conflito',
        });
        expect(info).toHaveBeenCalledWith('hor_recusado', {
            motivo: 'conflito',
        });
    });

    it('fails closed and logs only the error class when validation throws', async () => {
        configurarDisponibilidadeFixture();
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.mocked(agendamentoRepository.buscarConflito).mockRejectedValue(
            new Error('private customer details'),
        );

        const resultado = await __testables.revalidarHorarioInterativo(
            'servico-1',
            DIA_FIXTURE,
            '14:00',
        );

        expect(resultado).toMatchObject({
            resultadoValidacao: 'erro',
            horarioDisponivel: false,
        });
        expect(warning).toHaveBeenCalledWith('hor_validacao_erro', {
            tipoErro: 'Error',
        });
        expect(JSON.stringify(warning.mock.calls)).not.toContain(
            'private customer details',
        );
        expect(resultado.horarios).not.toContain('14:00');
    });

    it('validates every offered slot against touching bookings, lunch, and a partial block', async () => {
        configurarDisponibilidadeFixture({
            snapshotAgendamentos: [
                criarAgendamentoFixture('09:00', '09:30'),
                criarAgendamentoFixture('09:30', '10:00'),
            ],
            bloqueios: [criarBloqueioFixture('14:10', '14:20')],
            duracaoMinutos: 30,
            almoco: [720, 780],
        });

        const resultado = await __testables.calcularHorariosDiaInterativo(
            'servico-1',
            DIA_FIXTURE,
        );

        expect(resultado.status).toBe('ok');
        expect(resultado.horarios).not.toContain('09:00');
        expect(resultado.horarios).not.toContain('09:30');
        expect(resultado.horarios).not.toContain('12:00');
        expect(resultado.horarios).not.toContain('12:30');
        expect(resultado.horarios).not.toContain('14:00');
        await expect(
            Promise.all(
                resultado.horarios.map((horario) =>
                    agendamentoService.validarDisponibilidade(
                        `${DIA_FIXTURE}T${horario}:00-03:00`,
                        30,
                        false,
                        false,
                        'GEMINI',
                    ),
                ),
            ),
        ).resolves.toHaveLength(resultado.horarios.length);
    });

    it('formata resumo em Brasília para instante recebido em ISO UTC', async () => {
        const result = await __testables.prepararAgendamentoTool(
            '5511999999999',
            'prepare-utc',
            {
                nomeCliente: 'João Silva',
                servicoId: 'servico-1',
                dataHoraInicio: '2026-10-24T15:00:00Z',
            },
            ['João Silva'],
        );

        expect(result.resumo).toContain('sábado, 24/10/2026, às 15:00');
    });

    it('registra recusa de regra com status e mensagem sem sequências numéricas', async () => {
        const repository = new InMemoryPendingAgendamentoRepository();
        __testables.setPendingAgendamentoRepository(repository);
        await __testables.prepararAgendamentoTool(
            '5511999999999',
            'prepare-rule',
            {
                nomeCliente: 'João Silva',
                servicoId: 'servico-1',
                dataHoraInicio: '2026-10-24T15:00:00-03:00',
            },
            ['João Silva'],
        );
        await repository.marcarResumoEnviado(
            '5511999999999',
            'prepare-rule',
            new Date(),
        );
        vi.spyOn(agendamentoService, 'criar').mockRejectedValue(
            new AppError('Falha para cliente 5511999999999 em 20261024.', 422),
        );
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});

        const result = await __testables.confirmarAgendamentoTool(
            '5511999999999',
            'confirm-rule',
        );

        expect(result.sucesso).toBe(false);
        expect(warning).toHaveBeenCalledOnce();
        expect(warning).toHaveBeenCalledWith(
            '[GEMINI TOOL] confirmarAgendamento recusado',
            expect.objectContaining({
                motivo: 'regra',
                status: 422,
                mensagem: 'Falha para cliente [mascarado] em [mascarado].',
            }),
        );
    });

    it('registra recusa sem messageId', async () => {
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});

        await __testables.confirmarAgendamentoTool('5511999999999', null);

        expect(warning).toHaveBeenCalledOnce();
        expect(warning).toHaveBeenCalledWith(
            '[GEMINI TOOL] confirmarAgendamento recusado',
            { tool: 'confirmarAgendamento', motivo: 'sem_message_id' },
        );
    });
});
