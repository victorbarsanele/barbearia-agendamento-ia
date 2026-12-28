import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../lib/app-error';
import {
    observarFilaEspera,
    type EventoFilaEspera,
} from '../lib/fila-espera-events';

const serviceMocks = vi.hoisted(() => ({
    criar: vi.fn(),
    listarTodos: vi.fn(),
    listarComFiltros: vi.fn(),
    buscarPorId: vi.fn(),
    atualizar: vi.fn(),
    cancelar: vi.fn(),
    concluir: vi.fn(),
    simularLote: vi.fn(),
    criarLote: vi.fn(),
    vincularPacote: vi.fn(),
    desvincularPacote: vi.fn(),
    listarNumerosDoPacote: vi.fn(),
    trocarNumeroNoPacote: vi.fn(),
    obterEstadoConclusao: vi.fn(() => ({
        concluidoEm: null,
        concluidoPor: null,
        estornavel: false,
        autoConclusaoPendente: false,
    })),
}));

vi.mock('../services/agendamento.service', () => serviceMocks);

import * as agendamentoService from '../services/agendamento.service';
import { agendamentoRoutes } from './agendamento.routes';

describe('POST /agendamentos', () => {
    let app: ReturnType<typeof Fastify>;

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(agendamentoService.criar).mockResolvedValue({
            id: 'agendamento-1',
        } as never);
        app = Fastify();
    });

    afterEach(async () => {
        await app.close();
    });

    it('preserva criação sem pacote e define origem do painel', async () => {
        await app.register(agendamentoRoutes);
        const response = await app.inject({
            method: 'POST',
            url: '/agendamentos',
            payload: {
                clienteId: 'cliente-1',
                servicoId: 'servico-1',
                dataHoraInicio: '2026-11-02T10:00:00-03:00',
                origem: 'WHATSAPP_IA',
            },
        });

        expect(response.statusCode).toBe(201);
        expect(response.json()).toMatchObject({
            estornavel: false,
            autoConclusaoPendente: false,
        });
        expect(agendamentoService.criar).toHaveBeenCalledWith({
            clienteId: 'cliente-1',
            servicoId: 'servico-1',
            pacoteId: undefined,
            pacoteClienteId: undefined,
            dataHoraInicio: '2026-11-02T10:00:00-03:00',
            registroRetroativo: false,
            permitirForaDoExpediente: false,
            permitirEncaixe: false,
            origem: 'PAINEL',
        });
    });

    it('aceita override explícito na criação avulsa', async () => {
        await app.register(agendamentoRoutes);
        const response = await app.inject({
            method: 'POST',
            url: '/agendamentos',
            payload: {
                clienteId: 'cliente-1',
                servicoId: 'servico-1',
                dataHoraInicio: '2026-11-02T08:30:00-03:00',
                permitirForaDoExpediente: true,
            },
        });

        expect(response.statusCode).toBe(201);
        expect(agendamentoService.criar).toHaveBeenCalledWith(
            expect.objectContaining({
                permitirForaDoExpediente: true,
                origem: 'PAINEL',
            }),
        );
    });

    it('aceita permissão de encaixe e devolve o flag persistido', async () => {
        vi.mocked(agendamentoService.criar).mockResolvedValueOnce({
            id: 'agendamento-1',
            encaixe: true,
        } as never);
        await app.register(agendamentoRoutes);
        const response = await app.inject({
            method: 'POST',
            url: '/agendamentos',
            payload: {
                clienteId: 'cliente-1',
                servicoId: 'servico-1',
                dataHoraInicio: '2026-11-02T10:00:00-03:00',
                permitirEncaixe: true,
            },
        });

        expect(response.statusCode).toBe(201);
        expect(response.json()).toMatchObject({ encaixe: true });
        expect(agendamentoService.criar).toHaveBeenCalledWith(
            expect.objectContaining({
                permitirEncaixe: true,
                origem: 'PAINEL',
            }),
        );
    });

    it('preserva contrato HTTP do erro estruturado', async () => {
        vi.mocked(agendamentoService.criar).mockRejectedValueOnce(
            new AppError(
                'Agendamento deve estar dentro do horário de funcionamento.',
                422,
                {
                    code: 'FORA_DO_EXPEDIENTE',
                    motivos: ['fora_funcionamento', 'almoco'],
                },
            ),
        );
        await app.register(agendamentoRoutes);

        const response = await app.inject({
            method: 'POST',
            url: '/agendamentos',
            payload: {
                clienteId: 'cliente-1',
                servicoId: 'servico-1',
                dataHoraInicio: '2026-11-02T08:30:00-03:00',
            },
        });

        expect(response.statusCode).toBe(422);
        expect(response.json()).toEqual({
            message:
                'Agendamento deve estar dentro do horário de funcionamento.',
            code: 'FORA_DO_EXPEDIENTE',
            motivos: ['fora_funcionamento', 'almoco'],
        });
    });

    it('serializa o código CONFLITO_HORARIO no 409', async () => {
        vi.mocked(agendamentoService.criar).mockRejectedValueOnce(
            new AppError('Já existe um agendamento nesse horário.', 409, {
                code: 'CONFLITO_HORARIO',
            }),
        );
        await app.register(agendamentoRoutes);
        const response = await app.inject({
            method: 'POST',
            url: '/agendamentos',
            payload: {
                clienteId: 'cliente-1',
                servicoId: 'servico-1',
                dataHoraInicio: '2026-11-02T10:00:00-03:00',
            },
        });

        expect(response.statusCode).toBe(409);
        expect(response.json()).toEqual({
            message: 'Já existe um agendamento nesse horário.',
            code: 'CONFLITO_HORARIO',
        });
    });

    it('aceita pacoteId opcional e encaminha ao serviço', async () => {
        await app.register(agendamentoRoutes);
        const response = await app.inject({
            method: 'POST',
            url: '/agendamentos',
            payload: {
                clienteId: 'cliente-1',
                servicoId: 'servico-1',
                pacoteId: 'cuid-pacote-1',
                dataHoraInicio: '2026-11-02T10:00:00-03:00',
            },
        });

        expect(response.statusCode).toBe(201);
        expect(agendamentoService.criar).toHaveBeenCalledWith(
            expect.objectContaining({ pacoteId: 'cuid-pacote-1' }),
        );
    });

    it('descarta campos fora da whitelist', async () => {
        await app.register(agendamentoRoutes);
        const response = await app.inject({
            method: 'POST',
            url: '/agendamentos',
            payload: {
                clienteId: 'cliente-1',
                servicoId: 'servico-1',
                pacoteId: 'cuid-pacote-1',
                usosAnteriores: 1,
                dataHoraInicio: '2026-11-02T10:00:00-03:00',
            },
        });

        expect(response.statusCode).toBe(201);
        expect(agendamentoService.criar).toHaveBeenCalledOnce();
        expect(
            vi.mocked(agendamentoService.criar).mock.calls[0]?.[0],
        ).not.toHaveProperty('usosAnteriores');
    });
    it('não aceita configuração de antecedência no body', async () => {
        await app.register(agendamentoRoutes);
        const response = await app.inject({
            method: 'POST',
            url: '/agendamentos',
            payload: {
                clienteId: 'cliente-1',
                servicoId: 'servico-1',
                dataHoraInicio: '2026-11-02T10:00:00-03:00',
                MIN_ANTECEDENCIA_MINUTOS: 0,
            },
        });

        expect(response.statusCode).toBe(201);
        expect(agendamentoService.criar).toHaveBeenCalledOnce();
        expect(agendamentoService.criar).not.toHaveBeenCalledWith(
            expect.objectContaining({ MIN_ANTECEDENCIA_MINUTOS: 0 }),
        );
    });
});

describe('POST /agendamentos/lote', () => {
    let app: ReturnType<typeof Fastify>;

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(agendamentoService.simularLote).mockResolvedValue({
            disponiveis: [],
            conflitos: [],
        } as never);
        vi.mocked(agendamentoService.criarLote).mockResolvedValue({
            loteId: 'lote-1',
            criados: [],
            falhados: [],
        } as never);
        app = Fastify();
    });

    afterEach(async () => {
        await app.close();
    });

    it.each([
        ['/agendamentos/lote/simular', 'simularLote'],
        ['/agendamentos/lote', 'criarLote'],
    ] as const)(
        'aceita pacoteId em %s e fixa origem PAINEL',
        async (url, method) => {
            await app.register(agendamentoRoutes);
            const response = await app.inject({
                method: 'POST',
                url,
                payload: {
                    clienteId: 'cliente-1',
                    servicoId: 'servico-1',
                    pacoteId: 'pacote-1',
                    slots: [{ data: '2026-11-02', horario: '10:00' }],
                },
            });

            expect(response.statusCode).toBe(
                url.endsWith('/simular') ? 200 : 201,
            );
            expect(agendamentoService[method]).toHaveBeenCalledWith(
                expect.objectContaining({
                    pacoteId: 'pacote-1',
                    origem: 'PAINEL',
                }),
            );
        },
    );

    it.each([
        ['/agendamentos/lote', false],
        ['/agendamentos/lote', true],
        ['/agendamentos/lote/simular', false],
        ['/agendamentos/lote/simular', true],
    ] as const)(
        'rejeita override em %s (pacoteId=%s)',
        async (url, comPacote) => {
            await app.register(agendamentoRoutes);
            const response = await app.inject({
                method: 'POST',
                url,
                payload: {
                    clienteId: 'cliente-1',
                    servicoId: 'servico-1',
                    ...(comPacote ? { pacoteId: 'pacote-1' } : {}),
                    slots: [{ data: '2026-11-02', horario: '10:00' }],
                    permitirForaDoExpediente: true,
                },
            });

            expect(response.statusCode).toBe(400);
            expect(agendamentoService.simularLote).not.toHaveBeenCalled();
            expect(agendamentoService.criarLote).not.toHaveBeenCalled();
        },
    );

    it.each([
        ['/agendamentos/lote', 'criarLote'],
        ['/agendamentos/lote/simular', 'simularLote'],
    ] as const)('ignora permitirEncaixe em %s', async (url, method) => {
        await app.register(agendamentoRoutes);
        const response = await app.inject({
            method: 'POST',
            url,
            payload: {
                clienteId: 'cliente-1',
                servicoId: 'servico-1',
                slots: [{ data: '2026-11-02', horario: '10:00' }],
                permitirEncaixe: true,
            },
        });

        expect(response.statusCode).toBe(url.endsWith('/simular') ? 200 : 201);
        expect(agendamentoService[method]).toHaveBeenCalledOnce();
        expect(agendamentoService[method]).not.toHaveBeenCalledWith(
            expect.objectContaining({ permitirEncaixe: true }),
        );
    });

    it.each([
        ['/agendamentos/lote/simular', 'simularLote'],
        ['/agendamentos/lote', 'criarLote'],
    ] as const)('preserva payload sem pacote em %s', async (url, method) => {
        await app.register(agendamentoRoutes);
        const response = await app.inject({
            method: 'POST',
            url,
            payload: {
                clienteId: 'cliente-1',
                servicoId: 'servico-1',
                slots: [{ data: '2026-11-02', horario: '10:00' }],
            },
        });

        expect(response.statusCode).toBe(url.endsWith('/simular') ? 200 : 201);
        expect(agendamentoService[method]).toHaveBeenCalledWith(
            expect.objectContaining({ origem: 'PAINEL' }),
        );
        expect(agendamentoService[method]).not.toHaveBeenCalledWith(
            expect.objectContaining({ pacoteId: expect.anything() }),
        );
    });

    it.each(['/agendamentos/lote/simular', '/agendamentos/lote'])(
        'rejeita pacoteId e pacoteClienteId simultâneos em %s',
        async (url) => {
            await app.register(agendamentoRoutes);
            const response = await app.inject({
                method: 'POST',
                url,
                payload: {
                    clienteId: 'cliente-1',
                    servicoId: 'servico-1',
                    pacoteId: 'pacote-1',
                    pacoteClienteId: 'pacote-cliente-1',
                    slots: [{ data: '2026-11-02', horario: '10:00' }],
                },
            });

            expect(response.statusCode).toBe(400);
            expect(agendamentoService.simularLote).not.toHaveBeenCalled();
            expect(agendamentoService.criarLote).not.toHaveBeenCalled();
        },
    );

    it('serializa detalhes do erro atômico sem campos quando ausentes', async () => {
        await app.register(agendamentoRoutes);
        vi.mocked(agendamentoService.criarLote).mockRejectedValue(
            new AppError('Horário indisponível.', 409, {
                slot: { data: '2026-11-02', horario: '10:00' },
                motivo: 'conflito_horario',
            }),
        );
        const response = await app.inject({
            method: 'POST',
            url: '/agendamentos/lote',
            payload: {
                clienteId: 'cliente-1',
                servicoId: 'servico-1',
                pacoteId: 'pacote-1',
                slots: [{ data: '2026-11-02', horario: '10:00' }],
            },
        });

        expect(response.statusCode).toBe(409);
        expect(response.json()).toEqual({
            message: 'Horário indisponível.',
            slot: { data: '2026-11-02', horario: '10:00' },
            motivo: 'conflito_horario',
        });
    });
    it.each([
        ['/agendamentos/lote', 'criarLote'],
        ['/agendamentos/lote/simular', 'simularLote'],
    ] as const)(
        'não aceita folga de oferta no body de %s',
        async (url, method) => {
            await app.register(agendamentoRoutes);
            const response = await app.inject({
                method: 'POST',
                url,
                payload: {
                    clienteId: 'cliente-1',
                    servicoId: 'servico-1',
                    slots: [{ data: '2026-11-02', horario: '10:00' }],
                    OFERTA_FOLGA_MINUTOS: 120,
                },
            });

            expect(response.statusCode).toBe(
                url.endsWith('/simular') ? 200 : 201,
            );
            expect(agendamentoService[method]).toHaveBeenCalledOnce();
            expect(agendamentoService[method]).not.toHaveBeenCalledWith(
                expect.objectContaining({ OFERTA_FOLGA_MINUTOS: 120 }),
            );
        },
    );
});

describe('PUT /agendamentos/:id', () => {
    let app: ReturnType<typeof Fastify>;

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(agendamentoService.atualizar).mockResolvedValue({
            id: 'agendamento-1',
            encaixe: true,
        } as never);
        app = Fastify();
    });

    afterEach(async () => {
        await app.close();
    });

    it('ignora origem do body e fixa PAINEL no servidor', async () => {
        await app.register(agendamentoRoutes);
        const response = await app.inject({
            method: 'PUT',
            url: '/agendamentos/agendamento-1',
            payload: {
                clienteId: 'cliente-1',
                servicoId: 'servico-1',
                dataHoraInicio: '2026-11-02T08:30:00-03:00',
                status: 'AGENDADO',
                permitirForaDoExpediente: true,
                permitirEncaixe: true,
                origem: 'WHATSAPP_IA',
            },
        });

        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({ encaixe: true });
        expect(agendamentoService.atualizar).toHaveBeenCalledWith(
            'agendamento-1',
            expect.objectContaining({
                permitirForaDoExpediente: true,
                permitirEncaixe: true,
                origem: 'PAINEL',
            }),
        );
        expect(
            vi.mocked(agendamentoService.atualizar).mock.calls[0]?.[1],
        ).not.toHaveProperty('origem', 'WHATSAPP_IA');
    });

    it('aceita pacoteId e encaminha ao service', async () => {
        let schemaBody: Record<string, unknown> | undefined;
        app.addHook(
            'onRoute',
            (routeOptions: {
                method: string | string[];
                url: string;
                schema?: { body?: unknown };
            }) => {
                if (
                    routeOptions.method === 'PUT' &&
                    routeOptions.url === '/agendamentos/:id'
                ) {
                    schemaBody = routeOptions.schema?.body as
                        | Record<string, unknown>
                        | undefined;
                }
            },
        );
        await app.register(agendamentoRoutes);
        const response = await app.inject({
            method: 'PUT',
            url: '/agendamentos/agendamento-1',
            payload: {
                clienteId: 'cliente-1',
                servicoId: 'servico-1',
                pacoteId: 'pacote-1',
                dataHoraInicio: '2026-11-02T10:00:00-03:00',
                status: 'AGENDADO',
            },
        });

        expect(response.statusCode).toBe(200);
        expect(agendamentoService.atualizar).toHaveBeenCalledWith(
            'agendamento-1',
            expect.objectContaining({ pacoteId: 'pacote-1' }),
        );
        expect(schemaBody).toMatchObject({
            additionalProperties: false,
            properties: { pacoteId: { type: 'string', minLength: 1 } },
        });
    });
});

describe('resposta de listagem e detalhe', () => {
    let app: ReturnType<typeof Fastify>;
    const agendamento = {
        id: 'agendamento-1',
        encaixe: true,
        pacoteClienteId: null,
        status: 'AGENDADO',
        concluido: false,
        concluidoEm: null,
        concluidoPor: null,
        dataHoraInicio: new Date('2026-11-02T13:00:00Z'),
        dataHoraFim: new Date('2026-11-02T13:30:00Z'),
    };

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(agendamentoService.listarComFiltros).mockResolvedValue([
            agendamento,
        ] as never);
        vi.mocked(agendamentoService.listarTodos).mockResolvedValue([
            agendamento,
        ] as never);
        vi.mocked(agendamentoService.buscarPorId).mockResolvedValue(
            agendamento as never,
        );
        app = Fastify();
    });

    afterEach(async () => {
        await app.close();
    });

    it.each(['/agendamentos', '/agendamentos/agendamento-1'])(
        'devolve encaixe em %s',
        async (url) => {
            await app.register(agendamentoRoutes);
            const response = await app.inject({ method: 'GET', url });
            const payload = response.json();
            expect(response.statusCode).toBe(200);
            expect(
                url === '/agendamentos' ? payload[0] : payload,
            ).toMatchObject({ encaixe: true });
        },
    );

    it('mantém a listagem completa e o formato atual sem query params', async () => {
        await app.register(agendamentoRoutes);
        const response = await app.inject({
            method: 'GET',
            url: '/agendamentos',
        });

        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual([
            {
                id: 'agendamento-1',
                encaixe: true,
                pacoteClienteId: null,
                status: 'AGENDADO',
                concluido: false,
                concluidoEm: null,
                concluidoPor: null,
                dataHoraInicio: '2026-11-02T13:00:00.000Z',
                dataHoraFim: '2026-11-02T13:30:00.000Z',
                estornavel: false,
                autoConclusaoPendente: false,
            },
        ]);
        expect(agendamentoService.listarTodos).toHaveBeenCalledOnce();
        expect(agendamentoService.listarComFiltros).not.toHaveBeenCalled();
    });

    it('encaminha filtros combinados como datas e cliente', async () => {
        await app.register(agendamentoRoutes);
        const response = await app.inject({
            method: 'GET',
            url: '/agendamentos?de=2026-11-16T03:00:00.000Z&ate=2026-11-17T03:00:00.000Z&clienteId=cliente-1',
        });

        expect(response.statusCode).toBe(200);
        expect(agendamentoService.listarComFiltros).toHaveBeenCalledWith({
            de: new Date('2026-11-16T03:00:00.000Z'),
            ate: new Date('2026-11-17T03:00:00.000Z'),
            clienteId: 'cliente-1',
        });
        expect(agendamentoService.listarTodos).not.toHaveBeenCalled();
    });

    it.each([
        [
            'de=2026-11-16T00:00:00-03:00',
            { de: new Date('2026-11-16T03:00:00.000Z') },
        ],
        [
            'ate=2026-11-17T00:00:00-03:00',
            { ate: new Date('2026-11-17T03:00:00.000Z') },
        ],
        ['clienteId=cliente-1', { clienteId: 'cliente-1' }],
    ])('aceita filtro isolado %s', async (query, expected) => {
        await app.register(agendamentoRoutes);
        const response = await app.inject({
            method: 'GET',
            url: `/agendamentos?${query}`,
        });

        expect(response.statusCode).toBe(200);
        expect(agendamentoService.listarComFiltros).toHaveBeenCalledWith(
            expected,
        );
        expect(agendamentoService.listarTodos).not.toHaveBeenCalled();
    });

    it.each([
        '/agendamentos?de=invalida',
        '/agendamentos?de=2026-11-17T03:00:00.000Z&ate=2026-11-17T03:00:00.000Z',
        '/agendamentos?de=2026-11-18T03:00:00.000Z&ate=2026-11-17T03:00:00.000Z',
    ])('retorna 400 para query inválida: %s', async (url) => {
        await app.register(agendamentoRoutes);
        const response = await app.inject({ method: 'GET', url });

        expect(response.statusCode).toBe(400);
        expect(agendamentoService.listarComFiltros).not.toHaveBeenCalled();
        expect(agendamentoService.listarTodos).not.toHaveBeenCalled();
    });
});

describe('PATCH /agendamentos/:id/numero-pacote', () => {
    let app: ReturnType<typeof Fastify>;

    beforeEach(async () => {
        vi.clearAllMocks();
        app = Fastify();
        await app.register(agendamentoRoutes);
    });

    afterEach(async () => {
        await app.close();
    });

    it('repassa o número ao service', async () => {
        vi.mocked(agendamentoService.trocarNumeroNoPacote).mockResolvedValue({
            total: 3,
        } as never);

        const response = await app.inject({
            method: 'PATCH',
            url: '/agendamentos/agendamento-1/numero-pacote',
            payload: { numero: 2 },
        });

        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ total: 3 });
        expect(agendamentoService.trocarNumeroNoPacote).toHaveBeenCalledWith(
            'agendamento-1',
            2,
        );
    });

    it.each([{}, { numero: 0 }, { numero: 1.5 }])(
        'rejeita corpo inválido %o',
        async (payload) => {
            const response = await app.inject({
                method: 'PATCH',
                url: '/agendamentos/agendamento-1/numero-pacote',
                payload,
            });

            expect(response.statusCode).toBe(400);
            expect(
                agendamentoService.trocarNumeroNoPacote,
            ).not.toHaveBeenCalled();
        },
    );
});

describe('oferecer horário liberado à fila de espera', () => {
    let app: ReturnType<typeof Fastify>;
    const eventos: EventoFilaEspera[] = [];
    let parar: () => void;
    const horario = (id: string, dia: string) => ({
        id,
        dataHoraInicio: new Date(`${dia}T15:00:00-03:00`),
        dataHoraFim: new Date(`${dia}T15:30:00-03:00`),
    });
    const vaga = (dia: string) => ({
        tipo: 'vaga-aberta',
        inicio: new Date(`${dia}T15:00:00-03:00`),
        fim: new Date(`${dia}T15:30:00-03:00`),
    });
    const cancelar = (payload: Record<string, unknown>) =>
        app.inject({ method: 'DELETE', url: '/agendamentos/ag1', payload });
    const atualizar = (payload: Record<string, unknown>) =>
        app.inject({
            method: 'PUT',
            url: '/agendamentos/ag1',
            payload: {
                clienteId: 'cliente-1',
                servicoId: 'servico-1',
                dataHoraInicio: '2099-01-06T15:00:00-03:00',
                status: 'AGENDADO',
                ...payload,
            },
        });

    beforeEach(async () => {
        vi.clearAllMocks();
        eventos.length = 0;
        parar = observarFilaEspera((evento) => eventos.push(evento));
        serviceMocks.cancelar.mockResolvedValue({
            ...horario('ag1', '2099-01-05'),
            agendamentosAfetados: [],
        });
        serviceMocks.buscarPorId.mockImplementation(async (id: string) =>
            horario(id, id === 'ag1' ? '2099-01-05' : '2099-01-12'),
        );
        serviceMocks.atualizar.mockResolvedValue(horario('ag1', '2099-01-06'));
        app = Fastify();
        await app.register(agendamentoRoutes);
    });
    afterEach(async () => {
        parar();
        await app.close();
    });

    it('só oferece quando o barbeiro marca a opção', async () => {
        expect((await cancelar({})).statusCode).toBe(200);
        expect((await atualizar({})).statusCode).toBe(200);
        expect(eventos).toEqual([]);

        await cancelar({ oferecerFila: true });
        expect(eventos).toEqual([vaga('2099-01-05')]);
    });

    it('no lote, oferece o horário de cada agendamento cancelado', async () => {
        serviceMocks.cancelar.mockResolvedValue({
            ...horario('ag1', '2099-01-05'),
            agendamentosAfetados: ['ag2'],
        });
        await cancelar({ oferecerFila: true, aplicarParaLote: true });
        expect(eventos).toEqual([vaga('2099-01-05'), vaga('2099-01-12')]);
    });

    it('falha ao ler o lote não vira erro do cancelamento', async () => {
        vi.spyOn(console, 'error').mockImplementationOnce(() => undefined);
        serviceMocks.cancelar.mockResolvedValue({
            ...horario('ag1', '2099-01-05'),
            agendamentosAfetados: ['ag2'],
        });
        serviceMocks.buscarPorId.mockRejectedValue(new Error('banco'));
        expect((await cancelar({ oferecerFila: true })).statusCode).toBe(200);
    });

    it('horário que já passou não é oferecido', async () => {
        serviceMocks.cancelar.mockResolvedValue({
            ...horario('ag1', '2020-01-06'),
            agendamentosAfetados: [],
        });
        await cancelar({ oferecerFila: true });
        expect(eventos).toEqual([]);
    });

    it('na remarcação, oferece o horário antigo e não repassa a opção', async () => {
        await atualizar({ oferecerFila: true });
        expect(eventos).toEqual([vaga('2099-01-05')]);
        expect(serviceMocks.atualizar.mock.calls[0]![1]).not.toHaveProperty(
            'oferecerFila',
        );
    });

    it('edição sem mudança de horário não oferece', async () => {
        serviceMocks.atualizar.mockResolvedValue(horario('ag1', '2099-01-05'));
        await atualizar({ oferecerFila: true });
        expect(eventos).toEqual([]);
    });
});
