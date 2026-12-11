import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    createBooking: vi.fn(),
    validateAvailability: vi.fn(),
    findClient: vi.fn(),
    listClients: vi.fn(),
    listServices: vi.fn(),
    generateContent: vi.fn(),
    sendWhatsAppText: vi.fn(),
}));

vi.mock('@google/genai', () => ({
    FunctionCallingConfigMode: { AUTO: 'AUTO' },
    GoogleGenAI: class {
        models = { generateContent: mocks.generateContent };
    },
}));
vi.mock('../repositories/configuracaoAgenda.repository', () => ({
    obter: async () => ({ horizonteDias: null, limiteAte: null }),
    definir: async (configuracao: unknown) => configuracao,
}));
vi.mock('../repositories/agendamento.repository', () => ({
    listarTodos: vi.fn().mockResolvedValue([]),
    isViolacaoDeSobreposicao: vi.fn().mockReturnValue(false),
}));
vi.mock('../repositories/bloqueio.repository', () => ({
    listarTodos: vi.fn().mockResolvedValue([]),
}));
vi.mock('../repositories/cliente.repository', () => ({
    buscarPorTelefone: mocks.findClient,
    listarTodos: mocks.listClients,
    criar: vi.fn(),
}));
vi.mock('../repositories/servico.repository', () => ({
    listarTodos: mocks.listServices,
}));
vi.mock('../repositories/pacote.repository', () => ({
    listarLiberadosParaGemini: vi.fn().mockResolvedValue([]),
}));
vi.mock('../repositories/horarioFuncionamento.repository', () => ({
    listarTodos: vi.fn().mockResolvedValue([]),
}));
vi.mock('./agendamento.service', () => ({
    TIME_ZONE: 'America/Sao_Paulo',
    criar: mocks.createBooking,
    validarDisponibilidade: mocks.validateAvailability,
    atualizar: vi.fn(),
    cancelar: vi.fn(),
}));
vi.mock('./horario-funcionamento.service', () => ({
    carregarConfiguracao: vi.fn().mockResolvedValue(null),
}));
vi.mock('./lembrete-agendamento.service', () => ({
    consumirContextoRemarcacao: vi.fn().mockResolvedValue(null),
}));
vi.mock('../whatsapp/whatsapp-outbound.service', () => ({
    registrarLimpadorResumoEnviado: vi.fn(),
    sendWhatsAppText: mocks.sendWhatsAppText,
}));
vi.mock('../whatsapp/audio-error', () => ({
    describeSafeError: (error: unknown) =>
        error instanceof Error ? error.message : 'unknown',
}));
vi.mock('../whatsapp/audio-config', () => ({
    getAudioConfig: vi.fn().mockReturnValue({}),
}));

import { EstadoEscalonamento } from '@prisma/client';
import type { EscalationStateRepository } from '../repositories/escalation-state.repository';
import type {
    PendingAgendamento,
    PendingAgendamentoRepository,
} from '../repositories/pending-agendamento.repository';
import { __testables, processarMensagemWhatsapp } from './gemini.service';
import { RecentConfirmationStore } from './recent-confirmation.store';
import { ResumoEnviadoStore } from './resumo-enviado.store';
import {
    InMemoryInteractiveFlowStateStore,
    getInteractiveFlowStateStore,
    setInteractiveFlowStateStore,
} from './interactive-flow-state.store';

const phone = '5511999999999';
const createdMessageId = 'message-created';
const service = {
    id: 'service-cut',
    nome: 'Corte social, Degradê ou Tesoura',
    duracaoMinutos: 60,
    permiteExtensaoFechamento: false,
};
const draftValues = {
    nomeCliente: 'João Silva',
    telefoneCliente: phone,
    servicoId: service.id,
    dataHoraInicio: new Date('2026-10-17T18:00:00.000Z'),
};

class MemoryPendingRepository implements PendingAgendamentoRepository {
    private readonly drafts = new Map<string, PendingAgendamento>();

    async salvar(
        draft: Omit<PendingAgendamento, 'criadoEm'> & { criadoEm?: Date },
    ): Promise<PendingAgendamento> {
        const value = {
            ...draft,
            criadoEm: draft.criadoEm ?? new Date(),
            lembreteEnviadoEm: null,
            resumoEnviadoEm: null,
        };
        this.drafts.set(value.telefoneSessao, value);
        return { ...value };
    }

    async obterValido(
        telefoneSessao: string,
        agora: Date,
    ): Promise<PendingAgendamento | null> {
        const value = this.drafts.get(telefoneSessao);
        return value && value.expiraEm > agora ? { ...value } : null;
    }

    async consumir(
        telefoneSessao: string,
        messageIdAtual: string,
        agora: Date,
    ): Promise<PendingAgendamento | null> {
        const value = this.drafts.get(telefoneSessao);
        if (
            !value ||
            value.expiraEm <= agora ||
            value.resumoEnviadoEm == null ||
            value.mensagemCriacaoId === messageIdAtual
        ) {
            return null;
        }
        this.drafts.delete(telefoneSessao);
        return { ...value };
    }

    async restaurarSeAusente(draft: PendingAgendamento): Promise<boolean> {
        if (this.drafts.has(draft.telefoneSessao)) return false;
        this.drafts.set(draft.telefoneSessao, { ...draft });
        return true;
    }

    async listarElegiveisParaLembrete(
        agora: Date,
        criadoAte: Date,
    ): Promise<PendingAgendamento[]> {
        return [...this.drafts.values()]
            .filter(
                (draft) =>
                    draft.lembreteEnviadoEm == null &&
                    draft.expiraEm > agora &&
                    draft.criadoEm <= criadoAte,
            )
            .map((draft) => ({ ...draft }));
    }

    async reivindicarLembrete(
        telefoneSessao: string,
        mensagemCriacaoId: string,
        agora: Date,
    ): Promise<boolean> {
        const draft = this.drafts.get(telefoneSessao);
        if (
            !draft ||
            draft.mensagemCriacaoId !== mensagemCriacaoId ||
            draft.lembreteEnviadoEm != null ||
            draft.expiraEm <= agora
        ) {
            return false;
        }
        draft.lembreteEnviadoEm = agora;
        return draft.resumoEnviadoEm != null;
    }

    async marcarResumoEnviado(
        telefoneSessao: string,
        mensagemCriacaoId: string,
        agora: Date,
    ): Promise<boolean> {
        const draft = this.drafts.get(telefoneSessao);
        if (
            !draft ||
            draft.mensagemCriacaoId !== mensagemCriacaoId ||
            draft.expiraEm <= agora
        ) {
            return false;
        }
        draft.resumoEnviadoEm = agora;
        return true;
    }

    async invalidarResumoEnviado(
        telefoneSessao: string,
        agora: Date,
    ): Promise<boolean> {
        const draft = this.drafts.get(telefoneSessao);
        if (
            !draft ||
            draft.expiraEm <= agora ||
            draft.resumoEnviadoEm == null
        ) {
            return false;
        }
        draft.resumoEnviadoEm = null;
        return true;
    }

    async listarExpirados(agora: Date): Promise<PendingAgendamento[]> {
        return [...this.drafts.values()]
            .filter((draft) => draft.expiraEm < agora)
            .map((draft) => ({ ...draft }));
    }

    async listarParaAgendamento(): Promise<PendingAgendamento[]> {
        return [...this.drafts.values()].map((draft) => ({ ...draft }));
    }

    async apagarExpirado(
        telefoneSessao: string,
        agora: Date,
    ): Promise<boolean> {
        const draft = this.drafts.get(telefoneSessao);
        if (!draft || draft.expiraEm >= agora) return false;
        this.drafts.delete(telefoneSessao);
        return true;
    }

    async apagar(telefoneSessao: string): Promise<boolean> {
        const existed = this.drafts.has(telefoneSessao);
        this.drafts.delete(telefoneSessao);
        return existed;
    }
}

let pendingRepository: MemoryPendingRepository;
let currentTime: Date;
const escalationRepository = {
    obter: vi.fn(),
    escalar: vi.fn(),
    reivindicarAviso: vi.fn(),
    liberarAviso: vi.fn(),
    reivindicarAvisoMidia: vi.fn(),
    liberarAvisoMidia: vi.fn(),
    registrarRespostaHumana: vi.fn(),
    registrarRespostaHumanaIdempotente: vi.fn(),
} as unknown as EscalationStateRepository;

function seedDraft(
    options: {
        messageId?: string;
        expiresAt?: Date;
        servicoId?: string;
        telefoneCliente?: string;
    } = {},
): Promise<PendingAgendamento> {
    return pendingRepository.salvar({
        telefoneSessao: phone,
        ...draftValues,
        mensagemCriacaoId: options.messageId ?? createdMessageId,
        expiraEm: options.expiresAt ?? new Date(currentTime.getTime() + 60_000),
        servicoId: options.servicoId ?? service.id,
        telefoneCliente: options.telefoneCliente ?? phone,
    });
}

async function seedSentSummary(messageId = createdMessageId): Promise<void> {
    await pendingRepository.marcarResumoEnviado(phone, messageId, currentTime);
}

function latestGeminiRequest(): {
    config: {
        systemInstruction: string;
        tools: Array<{ functionDeclarations: Array<{ name: string }> }>;
    };
} {
    return mocks.generateContent.mock.calls.at(-1)![0] as {
        config: {
            systemInstruction: string;
            tools: Array<{ functionDeclarations: Array<{ name: string }> }>;
        };
    };
}

function toolNames(request: ReturnType<typeof latestGeminiRequest>): string[] {
    return request.config.tools[0].functionDeclarations.map(
        (declaration) => declaration.name,
    );
}

async function sendAmbiguousTurn(messageId = 'message-current') {
    await processarMensagemWhatsapp(phone, 'sim, mas muda pra 11h', messageId);
    return latestGeminiRequest();
}

beforeEach(() => {
    vi.useFakeTimers();
    currentTime = new Date('2026-10-15T12:00:00.000Z');
    vi.setSystemTime(currentTime);
    vi.resetAllMocks();
    vi.stubEnv('GEMINI_API_KEY', 'test-key');

    pendingRepository = new MemoryPendingRepository();
    __testables.setPendingAgendamentoRepository(pendingRepository);
    __testables.setResumoEnviadoStore(
        new ResumoEnviadoStore({ now: () => currentTime }),
    );
    __testables.setRecentConfirmationStore(
        new RecentConfirmationStore({ now: () => currentTime }),
    );
    __testables.setEscalationStateRepository(escalationRepository);
    __testables.limparMemoriaConversa(phone);
    setInteractiveFlowStateStore(
        new InMemoryInteractiveFlowStateStore({ now: () => currentTime }),
    );

    mocks.findClient.mockResolvedValue({
        id: 'client-1',
        nome: 'Cliente Teste',
        telefone: phone,
    });
    mocks.listClients.mockResolvedValue([]);
    mocks.listServices.mockResolvedValue([service]);
    mocks.validateAvailability.mockResolvedValue({
        dataHoraInicio: draftValues.dataHoraInicio,
        dataHoraFim: new Date('2026-10-17T19:00:00.000Z'),
    });
    mocks.createBooking.mockResolvedValue({
        id: 'booking-1',
        cliente: { nome: 'Cliente Teste' },
        servico: { nome: service.nome },
        dataHoraInicio: draftValues.dataHoraInicio,
        status: 'AGENDADO',
    });
    mocks.generateContent.mockResolvedValue({ text: 'Resposta Gemini.' });
    mocks.sendWhatsAppText.mockResolvedValue(undefined);
    escalationRepository.obter = vi.fn().mockResolvedValue({
        estado: EstadoEscalonamento.BOT,
        escaladoEm: null,
    });
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

describe('gemini pending context', () => {
    it('mantém o nome no rascunho de cliente não cadastrado', async () => {
        mocks.findClient.mockResolvedValue(null);
        await seedDraft();
        await seedSentSummary();

        const prompt = (await sendAmbiguousTurn()).config.systemInstruction;

        expect(prompt).toContain('- Nome: João Silva');
        expect(prompt).toContain('nome=João Silva');
        expect(prompt).not.toContain(
            'O cliente deste número de WhatsApp já está cadastrado',
        );
    });

    it('inclui contexto e confirmation tool para rascunho anterior ambíguo', async () => {
        const log = vi.spyOn(console, 'info').mockImplementation(() => {});
        await seedDraft();
        await seedSentSummary();

        const request = await sendAmbiguousTurn();
        const prompt = request.config.systemInstruction;

        expect(prompt).toContain('Rascunho pendente:');
        expect(prompt).toContain(
            'chame prepararAgendamento imediatamente com os dados combinados na conversa',
        );
        expect(prompt).toContain(
            'O último resumo deste rascunho ainda pode ser confirmado',
        );
        expect(prompt).toContain(
            'a duração e o preço retornados por buscarServicos podem ser informados quando úteis',
        );
        expect(prompt).toContain('IDs e códigos internos (cuid)');
        expect(prompt).toContain('nunca em texto ao cliente');
        expect(prompt).toContain('servicoId=service-cut');
        expect(prompt).not.toContain('nome=João Silva');
        expect(prompt).not.toContain('- Nome:');
        expect(prompt).toContain(
            'O cliente deste número de WhatsApp já está cadastrado',
        );
        expect(prompt).toContain(
            'o telefone do rascunho é o número deste WhatsApp',
        );
        expect(toolNames(request)).toContain('confirmarAgendamento');
        expect(toolNames(request)).toContain('prepararAgendamento');
        const turnLog = log.mock.calls.find(
            ([label]) => label === '[GEMINI TURNO]',
        );
        expect(turnLog?.[1]).toMatchObject({
            rascunhoPendenteNoInicio: true,
        });
        log.mockRestore();
    });

    it.each([
        ['sem rascunho', 'none'],
        ['rascunho expirado', 'expired'],
        ['rascunho da mensagem atual', 'current'],
    ])('omite contexto e confirmação para %s', async (_label, state) => {
        if (state === 'expired') {
            await seedDraft({
                expiresAt: new Date(currentTime.getTime() - 1),
            });
        } else if (state === 'current') {
            await seedDraft({ messageId: 'message-current' });
        }

        const request = await sendAmbiguousTurn();

        expect(request.config.systemInstruction).not.toContain(
            'Rascunho pendente:',
        );
        expect(toolNames(request)).not.toContain('confirmarAgendamento');
    });

    it('omite bloco quando serviço do rascunho não existe, mas mantém tool pelo rascunho válido', async () => {
        await seedDraft({ servicoId: 'missing-service' });
        await seedSentSummary();

        const request = await sendAmbiguousTurn();

        expect(request.config.systemInstruction).not.toContain(
            'Rascunho pendente:',
        );
        expect(toolNames(request)).toContain('confirmarAgendamento');
    });

    it('mantém rascunho invalidado, mas não permite confirmar até novo resumo', async () => {
        await seedDraft();
        await seedSentSummary();
        await pendingRepository.invalidarResumoEnviado(phone, currentTime);

        const request = await sendAmbiguousTurn();

        expect(request.config.systemInstruction).toContain(
            'Este rascunho NÃO pode ser confirmado',
        );
        expect(request.config.systemInstruction).toContain(
            'chame prepararAgendamento imediatamente com os dados combinados na conversa',
        );
        expect(toolNames(request)).not.toContain('confirmarAgendamento');
        expect(toolNames(request)).toContain('prepararAgendamento');
        await expect(
            pendingRepository.obterValido(phone, currentTime),
        ).resolves.toMatchObject({ resumoEnviadoEm: null });
    });

    it('reconstrói resumo igual ao retorno de prepararAgendamento', async () => {
        const prepared = await __testables.prepararAgendamentoTool(
            phone,
            createdMessageId,
            {
                nomeCliente: draftValues.nomeCliente,
                servicoId: service.id,
                dataHoraInicio: '2026-10-17T15:00:00-03:00',
            },
            ['João Silva'],
        );
        expect(prepared.sucesso).toBe(true);
        await sendAmbiguousTurn();

        expect(latestGeminiRequest().config.systemInstruction).toContain(
            prepared.resumo!,
        );
    });

    it('identifica telefone de outro número informado após normalização', async () => {
        await seedDraft({ telefoneCliente: '5511888888888' });

        const request = await sendAmbiguousTurn();

        expect(request.config.systemInstruction).toContain(
            'o telefone do rascunho é outro número informado pelo cliente',
        );
        expect(request.config.systemInstruction).not.toContain(
            'o telefone do rascunho é o número deste WhatsApp',
        );
    });

    it('usa mesmo telefone normalizado como WhatsApp padrão', async () => {
        await seedDraft({ telefoneCliente: '+55 (11) 99999-9999' });

        const request = await sendAmbiguousTurn();

        expect(request.config.systemInstruction).toContain(
            'o telefone do rascunho é o número deste WhatsApp',
        );
    });

    it('omite confirmation tool quando não há rascunho no início', async () => {
        const request = await sendAmbiguousTurn();

        expect(toolNames(request)).not.toContain('confirmarAgendamento');
        expect(toolNames(request)).toContain('prepararAgendamento');
    });

    it('loga apenas nomes de tools, iterações e presença de rascunho', async () => {
        const log = vi.spyOn(console, 'info').mockImplementation(() => {});
        mocks.generateContent
            .mockResolvedValueOnce({
                functionCalls: [
                    {
                        name: 'buscarServicos',
                        id: 'call-services',
                        args: { ignored: 'texto privado 5511999999999' },
                    },
                    {
                        name: 'consultarPacotesDisponiveis',
                        id: 'call-packages',
                        args: {},
                    },
                ],
                candidates: [{ content: { parts: [] } }],
            })
            .mockResolvedValueOnce({ text: 'Resposta Gemini.' });

        await processarMensagemWhatsapp(
            phone,
            'conteúdo privado',
            'message-log',
        );

        const entry = log.mock.calls.find(
            ([label]) => label === '[GEMINI TURNO]',
        );
        expect(entry?.[1]).toEqual({
            toolsChamadas: ['buscarServicos', 'consultarPacotesDisponiveis'],
            toolsDadosSanitizados: [],
            dicaDataCitada: false,
            datasCitadasISO: [],
            iteracoes: 2,
            rascunhoPendenteNoInicio: false,
        });
        expect(JSON.stringify(entry)).not.toContain('conteúdo privado');
        expect(JSON.stringify(entry)).not.toContain('5511999999999');
        log.mockRestore();
    });

    it('registra falha de serviço com argumento mascarado e instrução exata', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const invalidServiceArg = `unknown 5511999999999 ${'x'.repeat(90)}`;

        const result = await __testables.prepararAgendamentoTool(
            phone,
            'message-bad-service',
            {
                nomeCliente: 'Cliente Teste',
                servicoId: invalidServiceArg,
                dataHoraInicio: '2026-10-17T15:00:00-03:00',
            },
            ['Cliente Teste'],
        );

        expect(result).toMatchObject({
            sucesso: false,
            mensagem: 'Não encontrei esse serviço.',
            instrucao:
                'Chame buscarServicos e use o campo id retornado como servicoId.',
        });
        const entry = warn.mock.calls.find(([label]) =>
            String(label).includes('servico_nao_encontrado'),
        );
        expect(entry?.[1]).toMatchObject({
            servicoArgTipo: 'desconhecido',
            servicoArgComprimento: invalidServiceArg.length,
            servicoArg: invalidServiceArg
                .slice(0, 80)
                .replace(/\d+/g, '[mascarado]'),
        });
        expect(JSON.stringify(entry)).not.toContain('5511999999999');
        warn.mockRestore();
    });
});

describe('gemini interactive flow context', () => {
    const marcador =
        'Contexto do fluxo interativo em andamento (listas e botões enviados pelo backend)';

    function seedFlow(
        estado: Parameters<
            ReturnType<typeof getInteractiveFlowStateStore>['set']
        >[1] = {
            serviceId: service.id,
            data: '2026-12-14',
            etapa: 'periodo',
        },
    ): void {
        getInteractiveFlowStateStore().set(phone, estado);
    }

    it('injeta serviço, servicoId, data e etapa quando há estado e não há rascunho', async () => {
        seedFlow();

        await processarMensagemWhatsapp(phone, 'às 10', 'message-current');

        const prompt = latestGeminiRequest().config.systemInstruction;
        expect(prompt).toContain(marcador);
        expect(prompt).toContain(`serviço="${service.nome}"`);
        expect(prompt).toContain(`servicoId="${service.id}"`);
        expect(prompt).toContain('(2026-12-14)');
        expect(prompt).toContain('botões de período');
        expect(prompt).toContain('não pergunte o serviço de novo');
    });

    it('informa o período quando já escolhido', async () => {
        seedFlow({
            serviceId: service.id,
            data: '2026-12-14',
            periodo: 't',
            etapa: 'horario',
        });

        await processarMensagemWhatsapp(
            phone,
            'tem de tarde?',
            'message-current',
        );

        const prompt = latestGeminiRequest().config.systemInstruction;
        expect(prompt).toContain('período: tarde');
        expect(prompt).toContain('lista de horários enviada');
    });

    it('troca de serviço por texto: o contexto diz que o pedido novo prevalece', async () => {
        seedFlow();

        await processarMensagemWhatsapp(
            phone,
            'quero só barba',
            'message-current',
        );

        const prompt = latestGeminiRequest().config.systemInstruction;
        expect(prompt).toContain(marcador);
        expect(prompt).toContain(
            'se o cliente pedir outra coisa (outro serviço, cancelar, remarcar, falar com o barbeiro), o pedido novo prevalece',
        );
        expect(prompt).toContain(
            'chame buscarServicos apenas se o cliente mudar de serviço',
        );
        expect(prompt).toContain(
            'o pedido novo do cliente prevalece (outro serviço, cancelar, remarcar, falar com o barbeiro)',
        );
    });

    it('o system prompt mantém as regras de nunca reutilizar lista antiga', async () => {
        const prompt = __testables.buildSystemPrompt();

        expect(prompt).toContain('Nunca reutilize nem edite lista antiga');
        expect(prompt).toContain('Contexto do fluxo interativo em andamento');
    });

    it('estado expirado não gera bloco', async () => {
        seedFlow();
        currentTime = new Date(currentTime.getTime() + 30 * 60 * 1000);
        vi.setSystemTime(currentTime);

        await processarMensagemWhatsapp(phone, 'às 10', 'message-current');

        expect(latestGeminiRequest().config.systemInstruction).not.toContain(
            marcador,
        );
    });

    it('sem estado não gera bloco', async () => {
        await processarMensagemWhatsapp(phone, 'às 10', 'message-current');

        expect(latestGeminiRequest().config.systemInstruction).not.toContain(
            marcador,
        );
    });

    it('serviço inexistente no estado não gera bloco', async () => {
        seedFlow({ serviceId: 'missing-service', etapa: 'dia' });

        await processarMensagemWhatsapp(phone, 'oi', 'message-current');

        expect(latestGeminiRequest().config.systemInstruction).not.toContain(
            marcador,
        );
    });

    it('com rascunho existente o bloco não é injetado', async () => {
        await seedDraft();
        await seedSentSummary();
        seedFlow();

        await processarMensagemWhatsapp(phone, 'às 10', 'message-current');

        const prompt = latestGeminiRequest().config.systemInstruction;
        expect(prompt).toContain('Rascunho pendente:');
        expect(prompt).not.toContain(marcador);
    });

    it('salvar o rascunho limpa o estado', async () => {
        seedFlow();

        const prepared = await __testables.prepararAgendamentoTool(
            phone,
            createdMessageId,
            {
                nomeCliente: draftValues.nomeCliente,
                servicoId: service.id,
                dataHoraInicio: '2026-10-17T15:00:00-03:00',
            },
            ['João Silva'],
        );

        expect(prepared.sucesso).toBe(true);
        expect(getInteractiveFlowStateStore().get(phone)).toBeNull();
    });

    it('preparação rejeitada não limpa o estado', async () => {
        seedFlow();

        const prepared = await __testables.prepararAgendamentoTool(
            phone,
            createdMessageId,
            {
                nomeCliente: draftValues.nomeCliente,
                servicoId: 'missing-service',
                dataHoraInicio: '2026-10-17T15:00:00-03:00',
            },
            ['João Silva'],
        );

        expect(prepared.sucesso).toBe(false);
        expect(getInteractiveFlowStateStore().get(phone)).not.toBeNull();
    });

    it('escalar para humano limpa o estado', async () => {
        seedFlow();
        vi.mocked(escalationRepository.escalar).mockResolvedValue({
            novaEscalada: false,
        } as never);
        vi.mocked(escalationRepository.reivindicarAviso).mockResolvedValue({
            reivindicado: false,
        } as never);

        await __testables.escalarParaHumano(phone, 'palavra_chave');

        expect(getInteractiveFlowStateStore().get(phone)).toBeNull();
    });

    it('humano ativo ignora a mensagem e não consulta o Gemini', async () => {
        seedFlow();
        escalationRepository.obter = vi.fn().mockResolvedValue({
            estado: EstadoEscalonamento.HUMANO_ATIVO,
            escaladoEm: currentTime,
        });
        vi.spyOn(console, 'debug').mockImplementation(() => {});

        await processarMensagemWhatsapp(phone, 'Outro dia', 'message-current');

        expect(mocks.generateContent).not.toHaveBeenCalled();
    });
});
