import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setImmediate } from 'node:timers/promises';

const mocks = vi.hoisted(() => ({
    createBooking: vi.fn(),
    validateAvailability: vi.fn(),
    findClient: vi.fn(),
    listClients: vi.fn(),
    listServices: vi.fn(),
    findService: vi.fn(),
    generateContent: vi.fn(),
    sendWhatsAppText: vi.fn(),
    sendWhatsAppInteractive: vi.fn(),
    consumirContextoRemarcacao: vi.fn().mockResolvedValue(null),
    createBookingWithResult: vi.fn(),
    getHorizon: vi.fn(),
    transcribeAudio: vi.fn(),
    getAudioConfig: vi.fn(),
    downloadYCloudMedia: vi.fn(),
    enviarNotificacaoWhatsApp: vi.fn(),
}));

vi.mock('@google/genai', () => ({
    FunctionCallingConfigMode: { AUTO: 'AUTO' },
    GoogleGenAI: class {
        models = { generateContent: mocks.generateContent };
    },
}));

vi.mock('../repositories/configuracaoAgenda.repository', () => ({
    obter: mocks.getHorizon,
    definir: async (configuracao: unknown) => configuracao,
}));

vi.mock('../repositories/agendamento.repository', () => ({
    listarTodos: vi.fn().mockResolvedValue([]),
    isViolacaoDeSobreposicao: (error: unknown) =>
        error instanceof Error && error.message === 'EXCLUSION_CONFLICT',
}));
vi.mock('../repositories/bloqueio.repository', () => ({
    listarTodos: vi.fn().mockResolvedValue([]),
}));
vi.mock('../repositories/cliente.repository', () => ({
    buscarPorTelefone: mocks.findClient,
    listarTodos: mocks.listClients,
    criar: vi.fn().mockResolvedValue({
        id: 'cliente-1',
        nome: 'Cliente',
        telefone: '5511999999999',
    }),
}));
vi.mock('../repositories/servico.repository', () => ({
    buscarPorId: mocks.findService,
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
    criarComResultado: mocks.createBookingWithResult,
    validarDisponibilidade: mocks.validateAvailability,
    atualizar: vi.fn(),
    cancelar: vi.fn(),
}));
vi.mock('./horario-funcionamento.service', () => ({
    carregarConfiguracao: vi.fn().mockResolvedValue(null),
}));
vi.mock('../whatsapp/evolution-outbound.adapter', () => ({
    sendWhatsAppText: mocks.sendWhatsAppText,
}));
vi.mock('../whatsapp/ycloud-outbound.adapter', () => ({
    sendYCloudText: mocks.sendWhatsAppText,
    sendYCloudInteractive: mocks.sendWhatsAppInteractive,
}));
vi.mock('./lembrete-agendamento.service', () => ({
    consumirContextoRemarcacao: mocks.consumirContextoRemarcacao,
}));
vi.mock('./whatsapp-notification.service', () => ({
    enviarNotificacaoWhatsApp: mocks.enviarNotificacaoWhatsApp,
}));
vi.mock('../whatsapp/audio-error', () => ({
    describeSafeError: (error: unknown) =>
        error instanceof Error ? error.message : 'unknown',
}));
vi.mock('../whatsapp/audio-config', () => ({
    getAudioConfig: mocks.getAudioConfig,
}));
vi.mock('../whatsapp/ycloud-media-download', () => ({
    AUDIO_TRANSCRIPTION_MIME_TYPES: new Set(['audio/ogg']),
    compareAudioSha256: vi.fn().mockReturnValue(true),
    downloadYCloudMedia: mocks.downloadYCloudMedia,
    normalizeAudioMimeType: (mime: string | null | undefined) => mime ?? null,
}));
vi.mock('./gemini.service', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./gemini.service')>();
    return { ...actual, transcreverAudio: mocks.transcribeAudio };
});

import { EstadoEscalonamento } from '@prisma/client';
import type { EscalationStateRepository } from '../repositories/escalation-state.repository';
import type {
    PendingAgendamento,
    PendingAgendamentoRepository,
} from '../repositories/pending-agendamento.repository';
import { setPendingAgendamentoRepository } from '../repositories/pending-agendamento.repository';
import type { IncomingWhatsAppMessage } from '../whatsapp/types';
import { RecentConfirmationStore } from './recent-confirmation.store';
import { ResumoEnviadoStore } from './resumo-enviado.store';
import {
    __testables,
    esquecerConfirmacaoRecente,
    processarMensagemWhatsapp,
    tentarResumoDeterministicoInterativo,
} from './gemini.service';
import { processarCicloLembretes } from './pending-agendamento-reminder.service';
import { processarMensagemRecebida } from './whatsapp-incoming-message.service';

const phone = '5511999999999';
const creationId = 'message-created';
const summary =
    'Resumo do seu agendamento:\n- Serviço: Corte\n- Data: terça-feira, 20/10/2026, às 13:00\n- Telefone: (11) 99999-9999\n\n*Para confirmar, responda SIM.* Seu horário só será reservado depois da sua confirmação. Se algo estiver errado, me diga o que corrigir.';
const draftValues = {
    nomeCliente: 'João Silva',
    telefoneCliente: phone,
    servicoId: 'servico-1',
    dataHoraInicio: new Date('2026-10-20T16:00:00.000Z'),
};
const booking = {
    id: 'booking-1',
    cliente: { nome: 'Cliente' },
    servico: { nome: 'Corte' },
    dataHoraInicio: new Date('2026-10-20T16:00:00.000Z'),
    status: 'AGENDADO',
};

class InMemoryPendingRepository implements PendingAgendamentoRepository {
    private readonly drafts = new Map<string, PendingAgendamento>();

    async salvar(
        draft: Omit<PendingAgendamento, 'criadoEm'> & { criadoEm?: Date },
    ): Promise<PendingAgendamento> {
        const saved = {
            ...draft,
            criadoEm: draft.criadoEm ?? new Date(),
            lembreteEnviadoEm: null,
            resumoEnviadoEm: null,
        };
        this.drafts.set(saved.telefoneSessao, saved);
        return { ...saved };
    }

    async obterValido(
        telefoneSessao: string,
        agora: Date,
    ): Promise<PendingAgendamento | null> {
        const draft = this.drafts.get(telefoneSessao);
        return draft && draft.expiraEm > agora ? { ...draft } : null;
    }

    async consumir(
        telefoneSessao: string,
        messageIdAtual: string,
        agora: Date,
    ): Promise<PendingAgendamento | null> {
        const draft = this.drafts.get(telefoneSessao);
        if (
            !draft ||
            draft.expiraEm <= agora ||
            draft.resumoEnviadoEm == null ||
            draft.mensagemCriacaoId === messageIdAtual
        ) {
            return null;
        }
        this.drafts.delete(telefoneSessao);
        return { ...draft };
    }

    async restaurarSeAusente(draft: PendingAgendamento): Promise<boolean> {
        if (this.drafts.has(draft.telefoneSessao)) {
            return false;
        }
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

let pendingRepository: InMemoryPendingRepository;
let summaryStore: ResumoEnviadoStore;
let confirmationStore: RecentConfirmationStore;
let currentTime: Date;

const escalationRepository = {
    obter: vi.fn(),
    escalar: vi.fn(),
    reivindicarAviso: vi.fn(),
    liberarAviso: vi.fn(),
    reivindicarAvisoMidia: vi.fn(),
    liberarAvisoMidia: vi.fn(),
    contabilizarMensagemBot: vi.fn(),
    liberarAvisoLimite: vi.fn(),
    registrarRespostaHumana: vi.fn(),
    registrarRespostaHumanaIdempotente: vi.fn(),
} as unknown as EscalationStateRepository;

function seedDraft(
    expiresAt = new Date(currentTime.getTime() + 60_000),
    createdAt = currentTime,
    dataHoraInicio = draftValues.dataHoraInicio,
) {
    return pendingRepository.salvar({
        telefoneSessao: phone,
        ...draftValues,
        dataHoraInicio,
        mensagemCriacaoId: creationId,
        criadoEm: createdAt,
        expiraEm: expiresAt,
    });
}

async function seedSummary(resumo = summary): Promise<void> {
    summaryStore.registrar(phone, {
        mensagemCriacaoId: creationId,
        resumo,
    });
    await pendingRepository.marcarResumoEnviado(phone, creationId, currentTime);
}

function makeIncomingMessage(
    messageId: string,
    text: string,
): IncomingWhatsAppMessage {
    return {
        provider: 'test',
        messageId,
        phone,
        alternateUserId: null,
        kind: 'text',
        rawType: 'text',
        rawSubtype: null,
        text,
        isGroup: false,
        isFromMe: false,
    };
}

function historyTextsFromGeminiRequest(requestIndex = 0): string[] {
    const request = mocks.generateContent.mock.calls[requestIndex]?.[0] as
        | { contents?: Array<{ parts?: Array<{ text?: string }> }> }
        | undefined;
    return (request?.contents ?? [])
        .flatMap((content) => content.parts ?? [])
        .map((part) => part.text)
        .filter((text): text is string => typeof text === 'string');
}

beforeEach(() => {
    vi.useFakeTimers();
    currentTime = new Date('2026-10-15T12:00:00.000Z');
    vi.setSystemTime(currentTime);
    vi.resetAllMocks();
    escalationRepository.contabilizarMensagemBot = vi.fn().mockResolvedValue({
        resultado: 'PERMITIDO',
        janelaContador: 1,
        contadorDiario: 1,
        diaLocal: '2026-10-15',
        bloqueadoAte: null,
    });
    escalationRepository.liberarAvisoLimite = vi
        .fn()
        .mockResolvedValue(undefined);
    vi.stubEnv('GEMINI_API_KEY', 'test-key');
    vi.stubEnv('MIN_ANTECEDENCIA_MINUTOS', '60');
    vi.stubEnv('CONFIRMACAO_TOLERANCIA_MINUTOS', '0');
    vi.stubEnv('AVISO_CURTO_PRAZO_MINUTOS', '60');
    vi.stubEnv('BARBER_PHONE', '');
    vi.stubEnv('WHATSAPP_ALLOWLIST', '');
    vi.stubEnv('WHATSAPP_PROVIDER', 'evolution');

    pendingRepository = new InMemoryPendingRepository();
    summaryStore = new ResumoEnviadoStore({ now: () => currentTime });
    confirmationStore = new RecentConfirmationStore({
        now: () => currentTime,
    });
    __testables.setPendingAgendamentoRepository(pendingRepository);
    setPendingAgendamentoRepository(pendingRepository);
    __testables.setResumoEnviadoStore(summaryStore);
    __testables.setRecentConfirmationStore(confirmationStore);
    __testables.setEscalationStateRepository(escalationRepository);
    __testables.limparMemoriaConversa(phone);

    mocks.findClient.mockResolvedValue({
        id: 'client-1',
        nome: 'Cliente',
        telefone: phone,
    });
    mocks.listClients.mockResolvedValue([]);
    mocks.getHorizon.mockResolvedValue({
        horizonteDias: null,
        limiteAte: null,
    });
    mocks.listServices.mockResolvedValue([
        {
            id: 'servico-1',
            nome: 'Corte',
            duracaoMinutos: 30,
            permiteExtensaoFechamento: false,
        },
    ]);
    mocks.findService.mockResolvedValue({ id: 'servico-1', nome: 'Corte' });
    mocks.validateAvailability.mockResolvedValue({
        dataHoraInicio: draftValues.dataHoraInicio,
        dataHoraFim: new Date('2026-10-20T16:30:00.000Z'),
    });
    mocks.createBooking.mockResolvedValue(booking);
    mocks.createBookingWithResult.mockResolvedValue({ agendamento: booking });
    mocks.generateContent.mockResolvedValue({ text: 'Resposta do Gemini.' });
    mocks.sendWhatsAppText.mockResolvedValue(undefined);
    mocks.enviarNotificacaoWhatsApp.mockResolvedValue(null);
    mocks.getAudioConfig.mockReturnValue({
        transcriptionEnabled: true,
        maxConcurrency: 1,
        maxQueue: 2,
        maxBytes: 10_000,
        downloadTimeoutMs: 1_000,
    });
    mocks.downloadYCloudMedia.mockResolvedValue({
        ok: true,
        data: new Uint8Array([1, 2, 3]),
        contentType: 'audio/ogg',
    });
    mocks.transcribeAudio.mockResolvedValue({ ok: true, text: 'sim' });
    escalationRepository.obter = vi.fn().mockResolvedValue({
        estado: EstadoEscalonamento.BOT,
        escaladoEm: null,
    });
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

describe('gemini confirmation fast path', () => {
    it('marca reação do cliente e não envia lembrete depois', async () => {
        const expiresAt = new Date(currentTime.getTime() + 20 * 60_000);
        await seedDraft(
            expiresAt,
            new Date(currentTime.getTime() - 10 * 60_000),
        );
        await seedSummary();
        mocks.generateContent.mockResolvedValueOnce({
            text: 'Resposta Gemini.',
        });

        await processarMensagemWhatsapp(phone, 'oi', 'message-reaction');

        await expect(
            pendingRepository.obterValido(phone, currentTime),
        ).resolves.toMatchObject({
            lembreteEnviadoEm: currentTime,
            resumoEnviadoEm: null,
            expiraEm: expiresAt,
        });
        mocks.sendWhatsAppText.mockClear();

        await processarCicloLembretes();

        expect(mocks.sendWhatsAppText).not.toHaveBeenCalled();
        await expect(
            pendingRepository.obterValido(phone, currentTime),
        ).resolves.toMatchObject({
            expiraEm: expiresAt,
            lembreteEnviadoEm: currentTime,
            resumoEnviadoEm: null,
        });
    });

    it('mantém a confirmação após o lembrete e confirma ao receber Sim', async () => {
        await seedDraft(
            new Date(currentTime.getTime() + 30 * 60_000),
            new Date(currentTime.getTime() - 10 * 60_000),
        );
        await seedSummary();

        await processarCicloLembretes();

        expect(mocks.sendWhatsAppText).toHaveBeenCalledWith(
            phone,
            expect.stringContaining('Corte, terça-feira 20/10/2026, às 13:00'),
        );
        await expect(
            pendingRepository.obterValido(phone, currentTime),
        ).resolves.toMatchObject({ resumoEnviadoEm: currentTime });

        mocks.generateContent.mockClear();
        await processarMensagemWhatsapp(
            phone,
            'sim',
            'message-confirm-reminder',
        );

        expect(mocks.generateContent).not.toHaveBeenCalled();
        expect(mocks.createBooking).toHaveBeenCalledOnce();
        await expect(
            pendingRepository.obterValido(phone, currentTime),
        ).resolves.toBeNull();
    });

    it('envia resumo do backend após prepararAgendamento, não texto do Gemini', async () => {
        vi.stubEnv('PENDING_BOOKING_TTL_MS', '');
        mocks.generateContent
            .mockResolvedValueOnce({
                functionCalls: [
                    {
                        name: 'prepararAgendamento',
                        id: 'prepare-booking',
                        args: {
                            nomeCliente: 'João Silva',
                            servicoId: 'servico-1',
                            dataHoraInicio: '2026-10-20T13:00:00-03:00',
                        },
                    },
                ],
                candidates: [{ content: { parts: [] } }],
            })
            .mockResolvedValueOnce({ text: 'Resumo reescrito pelo Gemini.' });

        await processarMensagemWhatsapp(
            phone,
            'Quero agendar',
            'message-prepare',
        );

        const expectedSummary = summary.replace('João Silva', 'Cliente');
        expect(mocks.sendWhatsAppText).toHaveBeenCalledWith(
            phone,
            expectedSummary,
        );
        expect(summaryStore.obterValido(phone)).toMatchObject({
            mensagemCriacaoId: 'message-prepare',
            resumo: expectedSummary,
        });
        await expect(
            pendingRepository.obterValido(phone, currentTime),
        ).resolves.toMatchObject({
            expiraEm: new Date(currentTime.getTime() + 30 * 60_000),
            resumoEnviadoEm: currentTime,
        });

        await processarMensagemWhatsapp(
            phone,
            'Tenho uma dúvida',
            'message-next',
        );
        const history = historyTextsFromGeminiRequest(2);
        expect(history).toContain(expectedSummary);
        expect(history).not.toContain('Resumo reescrito pelo Gemini.');
    });

    it('does not confirm a stale 10:00 draft after Gemini offered 15:00', async () => {
        const staleTime = new Date('2026-10-15T13:00:00.000Z');
        const staleSummary = summary.replace(
            'terça-feira, 20/10/2026, às 13:00',
            'quinta-feira, 15/10/2026, às 10:00',
        );
        await seedDraft(
            new Date(currentTime.getTime() + 30 * 60_000),
            currentTime,
            staleTime,
        );
        await seedSummary(staleSummary);
        mocks.generateContent.mockResolvedValueOnce({
            text: 'Posso oferecer 15:00. Deseja agendar nesse horário?',
        });

        await processarMensagemWhatsapp(
            phone,
            'na verdade pode ser mais tarde',
            'message-change-time',
        );

        expect(mocks.generateContent).toHaveBeenCalledOnce();
        expect(mocks.createBooking).not.toHaveBeenCalled();
        await expect(
            pendingRepository.obterValido(phone, currentTime),
        ).resolves.toMatchObject({
            dataHoraInicio: staleTime,
            resumoEnviadoEm: null,
        });

        mocks.validateAvailability.mockResolvedValueOnce({
            dataHoraInicio: new Date('2026-10-15T18:00:00.000Z'),
            dataHoraFim: new Date('2026-10-15T18:30:00.000Z'),
        });
        mocks.generateContent
            .mockResolvedValueOnce({
                functionCalls: [
                    {
                        name: 'prepararAgendamento',
                        id: 'prepare-offered-15',
                        args: {
                            nomeCliente: 'João Silva',
                            servicoId: 'servico-1',
                            dataHoraInicio: '2026-10-15T15:00:00-03:00',
                        },
                    },
                ],
                candidates: [{ content: { parts: [] } }],
            })
            .mockResolvedValueOnce({ text: 'Resumo do horário das 15:00.' });
        await processarMensagemWhatsapp(phone, 'Sim', 'message-confirm-stale');

        expect(mocks.createBooking).not.toHaveBeenCalled();
        const confirmationTurn = mocks.generateContent.mock.calls[1][0] as {
            config: {
                systemInstruction: string;
                tools: Array<{
                    functionDeclarations: Array<{ name: string }>;
                }>;
            };
        };
        expect(confirmationTurn.config.systemInstruction).toContain(
            'O cliente respondeu afirmativamente, mas o resumo do rascunho não foi a última mensagem enviada',
        );
        expect(
            confirmationTurn.config.tools[0].functionDeclarations.map(
                (declaration) => declaration.name,
            ),
        ).not.toContain('confirmarAgendamento');
        await expect(
            pendingRepository.obterValido(phone, currentTime),
        ).resolves.toMatchObject({
            dataHoraInicio: new Date('2026-10-15T18:00:00.000Z'),
            resumoEnviadoEm: currentTime,
        });
    });

    it('prepares and sends a deterministic summary without Gemini, reusing the eligible client lookup', async () => {
        vi.stubEnv('CONFIRMATION_TIMING_ENABLED', 'true');
        mocks.findClient.mockResolvedValue({
            id: 'client-1',
            nome: 'João Silva',
            telefone: phone,
        });
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});
        const handoffText =
            'Quero agendar: Corte no dia 20/10/2026 (terça-feira) às 13:00';
        mocks.sendWhatsAppText.mockImplementationOnce(async () => {
            await expect(
                pendingRepository.obterValido(phone, currentTime),
            ).resolves.toMatchObject({
                mensagemCriacaoId: 'message-slot',
                resumoEnviadoEm: null,
            });
        });

        await expect(
            tentarResumoDeterministicoInterativo({
                phone,
                messageId: 'message-slot',
                servicoId: 'servico-1',
                data: '2026-10-20',
                horario: '13:00',
                textoHandoff: handoffText,
            }),
        ).resolves.toBe(true);

        const expectedSummary = summary;
        expect(mocks.generateContent).not.toHaveBeenCalled();
        expect(mocks.findClient).toHaveBeenCalledTimes(1);
        expect(mocks.validateAvailability).toHaveBeenCalledTimes(1);
        expect(mocks.sendWhatsAppText).toHaveBeenCalledTimes(1);
        expect(mocks.sendWhatsAppText).toHaveBeenCalledWith(
            phone,
            expectedSummary,
        );
        await expect(
            pendingRepository.obterValido(phone, currentTime),
        ).resolves.toMatchObject({
            telefoneSessao: phone,
            nomeCliente: 'João Silva',
            servicoId: 'servico-1',
            dataHoraInicio: new Date('2026-10-20T16:00:00.000Z'),
            mensagemCriacaoId: 'message-slot',
            expiraEm: new Date(currentTime.getTime() + 30 * 60_000),
            resumoEnviadoEm: currentTime,
        });
        expect(summaryStore.obterValido(phone)).toMatchObject({
            mensagemCriacaoId: 'message-slot',
            resumo: expectedSummary,
        });
        const deterministicLog = info.mock.calls.find(
            (call) => call[0] === 'hor_resumo_deterministico',
        );
        const timingLog = info.mock.calls.find(
            (call) =>
                call[0] === 'confirmation_timing' &&
                (call[1] as { phase?: string })?.phase === 'hor_ate_resumo',
        );
        expect(deterministicLog).toEqual([
            'hor_resumo_deterministico',
            { duracaoMs: expect.any(Number) },
        ]);
        expect(timingLog).toEqual([
            'confirmation_timing',
            { phase: 'hor_ate_resumo', durationMs: expect.any(Number) },
        ]);
        expect(JSON.stringify([deterministicLog, timingLog])).not.toContain(
            phone,
        );
        expect(JSON.stringify([deterministicLog, timingLog])).not.toContain(
            'João Silva',
        );

        await processarMensagemWhatsapp(
            phone,
            'Na verdade, pode ser às 14h',
            'message-next',
        );
        const history = historyTextsFromGeminiRequest();
        expect(history).toContain(handoffText);
        expect(history).toContain(expectedSummary);
    });

    it.each(['João', 'Thomas Guaçu', 'Cliente 2'])(
        'sends the summary without the registered name "%s"',
        async (nome) => {
            mocks.findClient.mockResolvedValue({
                id: 'client-1',
                nome,
                telefone: phone,
            });

            await expect(
                tentarResumoDeterministicoInterativo({
                    phone,
                    messageId: 'message-slot',
                    servicoId: 'servico-1',
                    data: '2026-10-20',
                    horario: '13:00',
                    textoHandoff: 'Quero agendar',
                }),
            ).resolves.toBe(true);

            expect(mocks.sendWhatsAppText).toHaveBeenCalledWith(phone, summary);
            await expect(
                pendingRepository.obterValido(phone, currentTime),
            ).resolves.toMatchObject({ nomeCliente: nome });
        },
    );

    it('falls back when cliente não cadastrado', async () => {
        mocks.findClient.mockResolvedValue(null);
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});

        await expect(
            tentarResumoDeterministicoInterativo({
                phone,
                messageId: 'message-slot',
                servicoId: 'servico-1',
                data: '2026-10-20',
                horario: '13:00',
                textoHandoff: 'Quero agendar',
            }),
        ).resolves.toBe(false);

        expect(info).toHaveBeenCalledWith('hor_resumo_fallback', {
            motivo: 'cliente_nao_cadastrado',
        });
        expect(mocks.sendWhatsAppText).not.toHaveBeenCalled();
        expect(mocks.generateContent).not.toHaveBeenCalled();
        await expect(
            pendingRepository.obterValido(phone, currentTime),
        ).resolves.toBeNull();
    });

    it('uses the configured horizon instead of the default horizon', async () => {
        mocks.findClient.mockResolvedValue({
            id: 'client-1',
            nome: 'João Silva',
            telefone: phone,
        });
        mocks.getHorizon.mockResolvedValue({
            horizonteDias: 1,
            limiteAte: null,
        });
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});

        await expect(
            tentarResumoDeterministicoInterativo({
                phone,
                messageId: 'message-slot',
                servicoId: 'servico-1',
                data: '2026-10-20',
                horario: '13:00',
                textoHandoff: 'Quero agendar',
            }),
        ).resolves.toBe(false);

        expect(mocks.getHorizon).toHaveBeenCalledOnce();
        expect(info).toHaveBeenCalledWith('hor_resumo_fallback', {
            motivo: 'fora_do_horizonte',
        });
        expect(mocks.validateAvailability).not.toHaveBeenCalled();
        expect(mocks.sendWhatsAppText).not.toHaveBeenCalled();
    });

    it.each([
        {
            caso: 'serviço não encontrado',
            configure: () => mocks.listServices.mockResolvedValue([]),
            motivo: 'servico_indisponivel',
        },
        {
            caso: 'disponibilidade recusada',
            configure: () =>
                mocks.validateAvailability.mockRejectedValue(
                    new Error('Horário indisponível.'),
                ),
            motivo: 'preparacao_rejeitada',
        },
        {
            caso: 'janela de confirmação curta',
            configure: () => {
                vi.stubEnv('MIN_ANTECEDENCIA_MINUTOS', '60');
                vi.stubEnv('CONFIRMACAO_TOLERANCIA_MINUTOS', '50');
            },
            motivo: 'preparacao_rejeitada',
            data: '2026-10-15',
            horario: '09:10',
        },
    ])('falls back for $caso', async ({ configure, motivo, data, horario }) => {
        mocks.findClient.mockResolvedValue({
            id: 'client-1',
            nome: 'João Silva',
            telefone: phone,
        });
        configure();
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});

        await expect(
            tentarResumoDeterministicoInterativo({
                phone,
                messageId: 'message-slot',
                servicoId: 'servico-1',
                data: data ?? '2026-10-20',
                horario: horario ?? '13:00',
                textoHandoff: 'Quero agendar',
            }),
        ).resolves.toBe(false);

        expect(info).toHaveBeenCalledWith('hor_resumo_fallback', { motivo });
        expect(mocks.sendWhatsAppText).not.toHaveBeenCalled();
        await expect(
            pendingRepository.obterValido(phone, currentTime),
        ).resolves.toBeNull();
    });

    it('falls back without sending when preparation throws', async () => {
        mocks.findClient.mockRejectedValue(new Error('lookup failed'));
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});

        await expect(
            tentarResumoDeterministicoInterativo({
                phone,
                messageId: 'message-slot',
                servicoId: 'servico-1',
                data: '2026-10-20',
                horario: '13:00',
                textoHandoff: 'Quero agendar',
            }),
        ).resolves.toBe(false);

        expect(info).toHaveBeenCalledWith('hor_resumo_fallback', {
            motivo: 'excecao',
        });
        expect(mocks.sendWhatsAppText).not.toHaveBeenCalled();
    });

    it('confirms SIM through the existing fast path after the deterministic summary', async () => {
        mocks.findClient.mockResolvedValue({
            id: 'client-1',
            nome: 'João Silva',
            telefone: phone,
        });
        await tentarResumoDeterministicoInterativo({
            phone,
            messageId: 'message-slot',
            servicoId: 'servico-1',
            data: '2026-10-20',
            horario: '13:00',
            textoHandoff:
                'Quero agendar: Corte no dia 20/10/2026 (terça-feira) às 13:00',
        });
        mocks.generateContent.mockClear();
        mocks.sendWhatsAppText.mockClear();

        await processarMensagemWhatsapp(phone, 'sim', 'message-confirm');

        expect(mocks.generateContent).not.toHaveBeenCalled();
        expect(mocks.createBooking).toHaveBeenCalledOnce();
        expect(mocks.sendWhatsAppText).toHaveBeenCalledWith(
            phone,
            'Agendamento confirmado: Corte, terça-feira, 20/10/2026, 13:00.',
        );
    });

    it('keeps package usage out of the deterministic summary and reports it only after confirmation', async () => {
        vi.stubEnv('VINCULO_AUTOMATICO_WHATSAPP_ENABLED', 'true');
        mocks.findClient.mockResolvedValue({
            id: 'client-1',
            nome: 'João Silva',
            telefone: phone,
        });
        mocks.createBookingWithResult.mockResolvedValue({
            agendamento: booking,
            pacote: { numero: 1, total: 4 },
        });

        await tentarResumoDeterministicoInterativo({
            phone,
            messageId: 'message-slot',
            servicoId: 'servico-1',
            data: '2026-10-20',
            horario: '13:00',
            textoHandoff:
                'Quero agendar: Corte no dia 20/10/2026 (terça-feira) às 13:00',
        });
        expect(mocks.generateContent).not.toHaveBeenCalled();
        expect(mocks.sendWhatsAppText).toHaveBeenCalledTimes(1);

        const summarySent = mocks.sendWhatsAppText.mock.calls[0]?.[1];
        expect(summarySent).not.toContain('Uso 1 de 4');
        expect(summarySent).toBe(summary);

        await processarMensagemWhatsapp(phone, 'sim', 'message-confirm');

        expect(mocks.sendWhatsAppText).toHaveBeenLastCalledWith(
            phone,
            'Agendamento confirmado: Corte, terça-feira, 20/10/2026, 13:00. Uso 1 de 4 do pacote.',
        );
    });

    it('limita expiração pelo piso de confirmação e registra métricas sem PII', async () => {
        vi.stubEnv('MIN_ANTECEDENCIA_MINUTOS', '60');
        vi.stubEnv('CONFIRMACAO_TOLERANCIA_MINUTOS', '50');
        vi.stubEnv('PENDING_BOOKING_TTL_MS', '7200000');
        const infoLog = vi.spyOn(console, 'info');

        const result = await __testables.prepararAgendamentoTool(
            phone,
            'message-limited-expiry',
            {
                nomeCliente: 'João Silva',
                servicoId: 'servico-1',
                dataHoraInicio: '2026-10-15T10:20:00-03:00',
            },
            ['João Silva'],
        );

        expect(result.sucesso).toBe(true);
        await expect(
            pendingRepository.obterValido(phone, currentTime),
        ).resolves.toMatchObject({
            expiraEm: new Date(currentTime.getTime() + 70 * 60_000),
        });
        const savedLog = infoLog.mock.calls.find(
            (call: unknown[]) =>
                call[0] === '[GEMINI TOOL] prepararAgendamento rascunho_salvo',
        );
        expect(savedLog?.[1]).toMatchObject({
            antecedenciaMin: 80,
            expiraEmMin: 70,
        });
        expect(JSON.stringify(savedLog)).not.toContain(phone);
        expect(JSON.stringify(savedLog)).not.toContain('João Silva');
        infoLog.mockRestore();
    });

    it('não salva quando resta menos de um minuto até o piso e informa o mínimo completo', async () => {
        vi.stubEnv('MIN_ANTECEDENCIA_MINUTOS', '60');
        vi.stubEnv('CONFIRMACAO_TOLERANCIA_MINUTOS', '50');
        const warningSpy = vi
            .spyOn(console, 'warn')
            .mockImplementation(() => undefined);

        const result = await __testables.prepararAgendamentoTool(
            phone,
            'message-too-close',
            {
                nomeCliente: 'João Silva',
                servicoId: 'servico-1',
                dataHoraInicio: '2026-10-15T09:10:30-03:00',
            },
            ['João Silva'],
        );

        expect(result).toMatchObject({
            sucesso: false,
            mensagem: expect.stringContaining('pelo menos 60 minutos'),
        });
        expect(warningSpy).toHaveBeenCalledWith(
            '[GEMINI TOOL] prepararAgendamento horario_rejeitado',
            expect.objectContaining({
                tool: 'prepararAgendamento',
                motivo: 'janela_confirmacao_curta',
                status: 422,
                antecedenciaMin: 10,
            }),
        );
        expect(JSON.stringify(warningSpy.mock.calls)).not.toContain(phone);
        expect(JSON.stringify(warningSpy.mock.calls)).not.toContain(
            'João Silva',
        );
        await expect(
            pendingRepository.obterValido(phone, currentTime),
        ).resolves.toBeNull();
        warningSpy.mockRestore();
    });

    it.each([
        {
            antecedencia: 1,
            minimo: 1,
            tolerancia: 1,
            horario: '09:01',
            expiraEmMin: 1,
        },
        {
            antecedencia: 18,
            minimo: 18,
            tolerancia: 8,
            horario: '09:18',
            expiraEmMin: 8,
        },
    ])(
        'formata aviso curto prazo com X=$antecedencia e Y=$expiraEmMin min',
        async ({ antecedencia, minimo, tolerancia, horario, expiraEmMin }) => {
            vi.stubEnv('MIN_ANTECEDENCIA_MINUTOS', String(minimo));
            vi.stubEnv('CONFIRMACAO_TOLERANCIA_MINUTOS', String(tolerancia));
            vi.stubEnv('AVISO_CURTO_PRAZO_MINUTOS', '60');

            const result = await __testables.prepararAgendamentoTool(
                phone,
                `message-short-notice-${antecedencia}`,
                {
                    nomeCliente: 'João Silva',
                    servicoId: 'servico-1',
                    dataHoraInicio: `2026-10-15T09:${String(antecedencia).padStart(2, '0')}:00-03:00`,
                },
                ['João Silva'],
            );

            expect(result.resumo).toBe(
                `Resumo do seu agendamento:\n- Serviço: Corte\n- Data: quinta-feira, 15/10/2026, às ${horario}\n- Telefone: (11) 99999-9999\n\n⚠️ Atenção: este horário é daqui a ${antecedencia} min (às ${horario}). Você consegue chegar na barbearia a tempo? Responda *sim* em até ${expiraEmMin} min para confirmar.\n\n*Para confirmar, responda SIM.* Seu horário só será reservado depois da sua confirmação. Se algo estiver errado, me diga o que corrigir.`,
            );
        },
    );

    it('reenvia resumo literal em mensagem sem letras ou dígitos, sem Gemini ou consumo do rascunho', async () => {
        await seedDraft();
        const originalDraft = await pendingRepository.obterValido(
            phone,
            currentTime,
        );

        await processarMensagemWhatsapp(phone, '??', 'message-question-mark');

        expect(mocks.generateContent).not.toHaveBeenCalled();
        expect(mocks.sendWhatsAppText).toHaveBeenCalledWith(phone, summary);
        await expect(
            pendingRepository.obterValido(phone, currentTime),
        ).resolves.toEqual({
            ...originalDraft,
            lembreteEnviadoEm: currentTime,
            resumoEnviadoEm: currentTime,
        });
    });

    it('ignora mensagem inbound sem letras ou dígitos quando não há rascunho', async () => {
        await processarMensagemRecebida({
            provider: 'ycloud',
            messageId: 'message-question-mark',
            phone,
            alternateUserId: null,
            kind: 'text',
            rawType: 'text',
            rawSubtype: null,
            text: '?',
            isGroup: false,
            isFromMe: false,
        });

        expect(mocks.generateContent).not.toHaveBeenCalled();
        expect(mocks.sendWhatsAppText).not.toHaveBeenCalled();
    });

    it.each([EstadoEscalonamento.ESCALADO, EstadoEscalonamento.HUMANO_ATIVO])(
        'ignora mensagem sem letras ou dígitos em estado %s',
        async (estado) => {
            await seedDraft();
            escalationRepository.obter = vi.fn().mockResolvedValue({
                estado,
                escaladoEm: currentTime,
            });

            await processarMensagemWhatsapp(
                phone,
                '?',
                'message-question-mark',
            );

            expect(mocks.generateContent).not.toHaveBeenCalled();
            expect(mocks.sendWhatsAppText).not.toHaveBeenCalled();
            await expect(
                pendingRepository.obterValido(phone, currentTime),
            ).resolves.not.toBeNull();
        },
    );

    it('confirma sim com rascunho e marcador, sem LLM, e limpa histórico', async () => {
        vi.stubEnv('CONFIRMATION_TIMING_ENABLED', 'true');
        await seedDraft();
        await seedSummary();
        const order: string[] = [];
        const infoSpy = vi
            .spyOn(console, 'info')
            .mockImplementation((...args) => {
                if (args[0] === '[GEMINI SERVICE] atalho_confirmacao') {
                    order.push('atalho');
                }
            });
        mocks.listServices.mockImplementationOnce(async () => {
            order.push('resolver_servico');
            return [
                {
                    id: 'servico-1',
                    nome: 'Corte',
                    duracaoMinutos: 30,
                    permiteExtensaoFechamento: false,
                },
            ];
        });

        await processarMensagemWhatsapp(phone, 'sim', 'message-confirm');

        expect(mocks.createBooking).toHaveBeenCalledTimes(1);
        expect(mocks.createBooking.mock.calls[0][0]).toMatchObject({
            origem: 'GEMINI',
        });
        expect(mocks.createBooking.mock.calls[0][1]).toEqual({
            minAntecedenciaMinutos: 60,
        });
        expect(mocks.generateContent).not.toHaveBeenCalled();
        expect(order.indexOf('atalho')).toBeGreaterThanOrEqual(0);
        expect(order.indexOf('resolver_servico')).toBeGreaterThan(
            order.indexOf('atalho'),
        );
        const timingRecords = infoSpy.mock.calls
            .filter(([event]) => event === 'confirmation_timing')
            .map(([, fields]) => fields as Record<string, unknown>);
        expect(timingRecords.map((record) => record.phase)).toEqual(
            expect.arrayContaining([
                'pre_atalho_total',
                'atalho_ate_confirmado',
                'total',
            ]),
        );
        expect(
            timingRecords.every(
                (record) =>
                    Object.keys(record).sort().join(',') === 'durationMs,phase',
            ),
        ).toBe(true);
        expect(mocks.enviarNotificacaoWhatsApp).not.toHaveBeenCalled();
        expect(infoSpy).toHaveBeenCalledWith(
            '[GEMINI TOOL] confirmarAgendamento confirmado',
            expect.objectContaining({ via: 'atalho' }),
        );
        infoSpy.mockRestore();
        expect(mocks.sendWhatsAppText).toHaveBeenCalledWith(
            phone,
            'Agendamento confirmado: Corte, terça-feira, 20/10/2026, 13:00.',
        );

        mocks.generateContent.mockResolvedValueOnce({
            text: 'Posso ajudar com mais alguma coisa?',
        });
        await processarMensagemWhatsapp(phone, 'outra dúvida', 'message-next');
        expect(historyTextsFromGeminiRequest()).not.toContain('sim');
        expect(historyTextsFromGeminiRequest()).not.toContain(
            'Agendamento confirmado: Corte, terça-feira, 20/10/2026, 13:00.',
        );
    });

    it('notifica barbeiro com parâmetros atuais quando confirmação fica abaixo do limiar', async () => {
        vi.stubEnv('MIN_ANTECEDENCIA_MINUTOS', '15');
        vi.stubEnv('CONFIRMACAO_TOLERANCIA_MINUTOS', '5');
        vi.stubEnv('AVISO_CURTO_PRAZO_MINUTOS', '60');
        vi.stubEnv('BARBER_PHONE', '5511987654321');
        const horario = new Date(currentTime.getTime() + 14 * 60_000);
        await seedDraft(
            new Date(currentTime.getTime() + 5 * 60_000),
            currentTime,
            horario,
        );
        await seedSummary();

        const resultado = await __testables.confirmarAgendamentoTool(
            phone,
            'message-short-notice',
        );

        expect(resultado).toMatchObject({ sucesso: true });
        expect(resultado.mensagem).toBe(
            'Agendamento confirmado: Corte, quinta-feira, 15/10/2026, 09:14.',
        );
        expect(mocks.enviarNotificacaoWhatsApp).toHaveBeenCalledWith(
            'agendamento_ultima_hora',
            '5511987654321',
            {
                nomeCliente: 'Cliente',
                servicos: 'Corte',
                horario: '09:14',
                minutos: '14',
            },
        );
    });

    it('preserva confirmação e resposta se configuração do aviso lança erro síncrono', async () => {
        vi.stubEnv('MIN_ANTECEDENCIA_MINUTOS', '15');
        vi.stubEnv('CONFIRMACAO_TOLERANCIA_MINUTOS', '5');
        vi.stubEnv('AVISO_CURTO_PRAZO_MINUTOS', 'abc');
        vi.stubEnv('BARBER_PHONE', '5511987654321');
        const errorSpy = vi
            .spyOn(console, 'error')
            .mockImplementation(() => {});
        await seedDraft(
            new Date(currentTime.getTime() + 5 * 60_000),
            currentTime,
            new Date(currentTime.getTime() + 14 * 60_000),
        );
        await seedSummary();

        const resultado = await __testables.confirmarAgendamentoTool(
            phone,
            'message-invalid-notice-config',
        );

        expect(resultado).toMatchObject({
            sucesso: true,
            mensagem:
                'Agendamento confirmado: Corte, quinta-feira, 15/10/2026, 09:14.',
        });
        expect(mocks.enviarNotificacaoWhatsApp).not.toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(
            '[GEMINI TOOL] aviso_barbeiro_falhou',
            expect.objectContaining({
                evento: 'aviso_barbeiro_falhou',
                erro: expect.any(String),
            }),
        );
        expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(
            '5511987654321',
        );
        errorSpy.mockRestore();
    });

    it.each([
        {
            descricao: 'acima do limiar',
            antecedenciaMin: 70,
            minimo: '15',
            tolerancia: '5',
        },
        {
            descricao: 'no padrão de 60 minutos',
            antecedenciaMin: 60,
            minimo: '60',
            tolerancia: '0',
        },
    ])(
        'não notifica barbeiro quando confirmação está $descricao',
        async ({ antecedenciaMin, minimo, tolerancia }) => {
            vi.stubEnv('MIN_ANTECEDENCIA_MINUTOS', minimo);
            vi.stubEnv('CONFIRMACAO_TOLERANCIA_MINUTOS', tolerancia);
            vi.stubEnv('AVISO_CURTO_PRAZO_MINUTOS', '60');
            vi.stubEnv('BARBER_PHONE', '5511987654321');
            await seedDraft(
                new Date(currentTime.getTime() + 5 * 60_000),
                currentTime,
                new Date(currentTime.getTime() + antecedenciaMin * 60_000),
            );
            await seedSummary();

            const resultado = await __testables.confirmarAgendamentoTool(
                phone,
                'message-outside-short-notice',
            );

            expect(resultado.sucesso).toBe(true);
            expect(mocks.enviarNotificacaoWhatsApp).not.toHaveBeenCalled();
        },
    );

    it.each([
        { telefone: '', motivo: 'sem_telefone' },
        { telefone: 'inválido', motivo: 'telefone_invalido' },
    ])(
        'pula aviso quando BARBER_PHONE está ausente ou inválido',
        async ({ telefone, motivo }) => {
            vi.stubEnv('MIN_ANTECEDENCIA_MINUTOS', '15');
            vi.stubEnv('CONFIRMACAO_TOLERANCIA_MINUTOS', '5');
            vi.stubEnv('BARBER_PHONE', telefone);
            const infoSpy = vi
                .spyOn(console, 'info')
                .mockImplementation(() => {});
            await seedDraft(
                new Date(currentTime.getTime() + 5 * 60_000),
                currentTime,
                new Date(currentTime.getTime() + 14 * 60_000),
            );
            await seedSummary();

            const resultado = await __testables.confirmarAgendamentoTool(
                phone,
                'message-no-barber-phone',
            );

            expect(resultado.sucesso).toBe(true);
            expect(mocks.enviarNotificacaoWhatsApp).not.toHaveBeenCalled();
            expect(infoSpy).toHaveBeenCalledWith(
                '[GEMINI TOOL] aviso_barbeiro_pulado',
                expect.objectContaining({
                    evento: 'aviso_barbeiro_pulado',
                    motivo,
                }),
            );
            infoSpy.mockRestore();
        },
    );

    it('pula aviso quando BARBER_PHONE está fora da allowlist', async () => {
        vi.stubEnv('MIN_ANTECEDENCIA_MINUTOS', '15');
        vi.stubEnv('CONFIRMACAO_TOLERANCIA_MINUTOS', '5');
        vi.stubEnv('BARBER_PHONE', '5511987654321');
        vi.stubEnv('WHATSAPP_ALLOWLIST', '+55 (11) 97777-7777');
        const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
        await seedDraft(
            new Date(currentTime.getTime() + 5 * 60_000),
            currentTime,
            new Date(currentTime.getTime() + 14 * 60_000),
        );
        await seedSummary();

        await __testables.confirmarAgendamentoTool(
            phone,
            'message-not-allowed',
        );

        expect(mocks.enviarNotificacaoWhatsApp).not.toHaveBeenCalled();
        expect(infoSpy).toHaveBeenCalledWith(
            '[GEMINI TOOL] aviso_barbeiro_pulado',
            expect.objectContaining({ motivo: 'fora_da_allowlist' }),
        );
        infoSpy.mockRestore();
    });

    it('envia aviso quando BARBER_PHONE está na allowlist', async () => {
        vi.stubEnv('MIN_ANTECEDENCIA_MINUTOS', '15');
        vi.stubEnv('CONFIRMACAO_TOLERANCIA_MINUTOS', '5');
        vi.stubEnv('BARBER_PHONE', '5511987654321');
        vi.stubEnv('WHATSAPP_ALLOWLIST', '+55 (11) 98765-4321');
        await seedDraft(
            new Date(currentTime.getTime() + 5 * 60_000),
            currentTime,
            new Date(currentTime.getTime() + 14 * 60_000),
        );
        await seedSummary();

        await __testables.confirmarAgendamentoTool(phone, 'message-allowed');

        expect(mocks.enviarNotificacaoWhatsApp).toHaveBeenCalledTimes(1);
    });

    it('preserva confirmação e registra falha segura se aviso ao barbeiro falhar', async () => {
        vi.stubEnv('MIN_ANTECEDENCIA_MINUTOS', '15');
        vi.stubEnv('CONFIRMACAO_TOLERANCIA_MINUTOS', '5');
        vi.stubEnv('BARBER_PHONE', '5511987654321');
        mocks.enviarNotificacaoWhatsApp.mockRejectedValueOnce(
            new Error('Falha do provedor sem dados pessoais.'),
        );
        const errorSpy = vi
            .spyOn(console, 'error')
            .mockImplementation(() => {});
        const unhandledRejectionSpy = vi.fn();
        process.on('unhandledRejection', unhandledRejectionSpy);
        await seedDraft(
            new Date(currentTime.getTime() + 5 * 60_000),
            currentTime,
            new Date(currentTime.getTime() + 14 * 60_000),
        );
        await seedSummary();

        try {
            const resultado = await __testables.confirmarAgendamentoTool(
                phone,
                'message-notification-failure',
            );
            await Promise.resolve();
            await setImmediate();

            expect(resultado.sucesso).toBe(true);
            expect(mocks.createBooking).toHaveBeenCalledTimes(1);
            expect(errorSpy).toHaveBeenCalledWith(
                '[GEMINI TOOL] aviso_barbeiro_falhou',
                expect.objectContaining({
                    evento: 'aviso_barbeiro_falhou',
                    antecedenciaMin: 14,
                }),
            );
            expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(
                '5511987654321',
            );
            expect(unhandledRejectionSpy).not.toHaveBeenCalled();
        } finally {
            process.off('unhandledRejection', unhandledRejectionSpy);
            errorSpy.mockRestore();
        }
    });

    it('não mantém cuid da resposta do modelo no histórico', async () => {
        const internalId = 'c123456789012345678901234';
        mocks.generateContent
            .mockResolvedValueOnce({
                text: `Corte (${internalId}) disponível.`,
            })
            .mockResolvedValueOnce({ text: 'Resposta seguinte.' });

        await processarMensagemWhatsapp(phone, 'Tenho horário?', 'message-id');
        await processarMensagemWhatsapp(phone, 'Qual serviço?', 'message-next');

        const secondRequest = mocks.generateContent.mock.calls[1]?.[0] as {
            contents: Array<{ parts?: Array<{ text?: string }> }>;
        };
        const history = JSON.stringify(secondRequest.contents);
        expect(history).toContain('Corte disponível.');
        expect(history).not.toContain(internalId);
    });

    it('usa mensagem atual como evidência de nome durante Function Calling', async () => {
        mocks.findClient.mockResolvedValue(null);
        mocks.listClients.mockResolvedValue([]);
        mocks.generateContent
            .mockResolvedValueOnce({
                functionCalls: [
                    {
                        name: 'prepararAgendamento',
                        id: 'prepare-name',
                        args: {
                            nomeCliente: 'João Silva',
                            servicoId: 'servico-1',
                            dataHoraInicio: '2026-10-20T15:00:00-03:00',
                        },
                    },
                ],
                candidates: [{ content: { parts: [] } }],
            })
            .mockResolvedValueOnce({ text: summary });

        await processarMensagemWhatsapp(
            phone,
            'Meu nome é João Silva',
            'message-current-name',
        );

        await expect(
            pendingRepository.obterValido(phone, currentTime),
        ).resolves.toMatchObject({ nomeCliente: 'João Silva' });
    });

    it('responde já confirmado a segundo sim com outro messageId', async () => {
        await seedDraft();
        await seedSummary();

        await processarMensagemWhatsapp(phone, 'sim', 'message-confirm-1');
        await processarMensagemWhatsapp(phone, 'sim', 'message-confirm-2');

        expect(mocks.createBooking).toHaveBeenCalledTimes(1);
        expect(mocks.generateContent).not.toHaveBeenCalled();
        expect(mocks.sendWhatsAppText).toHaveBeenLastCalledWith(
            phone,
            'Esse agendamento já está confirmado: Corte, terça-feira, 20/10/2026, 13:00.',
        );
    });

    it('sim após a pergunta de desmarcar vai ao Gemini, não ao "já confirmado"', async () => {
        await seedDraft();
        await seedSummary();
        await processarMensagemWhatsapp(phone, 'sim', 'message-confirm-1');
        mocks.generateContent.mockResolvedValueOnce({ text: 'Certo.' });

        esquecerConfirmacaoRecente(phone);
        await processarMensagemWhatsapp(phone, 'sim', 'message-confirm-2');

        expect(mocks.generateContent).toHaveBeenCalledOnce();
        expect(mocks.sendWhatsAppText).toHaveBeenLastCalledWith(
            phone,
            'Certo.',
        );
    });

    it('envia sim ao Gemini quando marcador não existe', async () => {
        await seedDraft();

        await processarMensagemWhatsapp(phone, 'sim', 'message-confirm');

        expect(mocks.createBooking).not.toHaveBeenCalled();
        expect(mocks.generateContent).toHaveBeenCalledTimes(1);
    });

    it('não confirma rascunho expirado', async () => {
        await seedDraft(new Date(currentTime.getTime() - 1));
        await seedSummary();

        await processarMensagemWhatsapp(phone, 'sim', 'message-confirm');

        expect(mocks.createBooking).not.toHaveBeenCalled();
        expect(mocks.generateContent).toHaveBeenCalledTimes(1);
    });

    it('confirma após 15 minutos mesmo com marcador de memória expirado', async () => {
        await seedDraft(new Date(currentTime.getTime() + 30 * 60_000));
        await seedSummary();
        currentTime = new Date(currentTime.getTime() + 15 * 60_000);
        vi.setSystemTime(currentTime);

        expect(summaryStore.obterValido(phone)).toBeNull();
        await processarMensagemWhatsapp(phone, 'sim', 'message-confirm');

        expect(mocks.createBooking).toHaveBeenCalledTimes(1);
        expect(mocks.generateContent).not.toHaveBeenCalled();
    });

    it('confirma após reinício simulado sem marcador ou histórico em memória', async () => {
        await seedDraft(new Date(currentTime.getTime() + 30 * 60_000));
        await seedSummary();
        summaryStore.limpar(phone);
        __testables.limparMemoriaConversa(phone);

        await processarMensagemWhatsapp(phone, 'sim', 'message-confirm');

        expect(mocks.createBooking).toHaveBeenCalledTimes(1);
        expect(mocks.generateContent).not.toHaveBeenCalled();
    });

    it('mantém marcador quando resposta LLM reapresenta resumo literal', async () => {
        await seedDraft();
        await seedSummary();
        mocks.generateContent.mockResolvedValueOnce({ text: summary });

        await processarMensagemWhatsapp(
            phone,
            'Tenho uma dúvida',
            'message-question',
        );
        expect(summaryStore.obterValido(phone)?.mensagemCriacaoId).toBe(
            creationId,
        );

        await processarMensagemWhatsapp(phone, 'sim', 'message-confirm');
        expect(mocks.createBooking).toHaveBeenCalledTimes(1);
        expect(mocks.generateContent).toHaveBeenCalledTimes(1);
    });

    it('não persiste envio quando o WhatsApp falha ao enviar o resumo', async () => {
        await seedDraft();
        mocks.generateContent
            .mockResolvedValueOnce({
                functionCalls: [
                    {
                        name: 'prepararAgendamento',
                        id: 'prepare-booking',
                        args: {
                            nomeCliente: 'João Silva',
                            servicoId: 'servico-1',
                            dataHoraInicio: '2026-10-20T13:00:00-03:00',
                        },
                    },
                ],
                candidates: [{ content: { parts: [] } }],
            })
            .mockResolvedValueOnce({ text: 'Resumo alternativo.' });
        mocks.sendWhatsAppText.mockRejectedValueOnce(
            new Error('whatsapp unavailable'),
        );

        await processarMensagemWhatsapp(
            phone,
            'Quero agendar',
            'message-prepare',
        );

        await expect(
            pendingRepository.obterValido(phone, currentTime),
        ).resolves.toMatchObject({ resumoEnviadoEm: null });
    });

    it('registra via gemini no log de confirmação pela ferramenta', async () => {
        await seedDraft();
        await seedSummary();
        const infoSpy = vi.spyOn(console, 'info');

        await __testables.confirmarAgendamentoTool(
            phone,
            'message-confirm',
            'gemini',
        );

        expect(infoSpy).toHaveBeenCalledWith(
            '[GEMINI TOOL] confirmarAgendamento confirmado',
            expect.objectContaining({ via: 'gemini' }),
        );
    });

    it.each(['sim, mas muda pra 11h', 'não'])(
        'envia mensagem ambígua %s ao Gemini',
        async (text) => {
            await seedDraft();
            await seedSummary();

            await processarMensagemWhatsapp(phone, text, 'message-ambiguous');

            expect(mocks.createBooking).not.toHaveBeenCalled();
            expect(mocks.generateContent).toHaveBeenCalledTimes(1);
        },
    );

    it('conflito usa texto fixo, consome rascunho e próximo sim usa contrato LLM', async () => {
        await seedDraft();
        await seedSummary();
        mocks.createBooking.mockRejectedValueOnce(
            new Error('EXCLUSION_CONFLICT'),
        );
        mocks.generateContent
            .mockResolvedValueOnce({
                functionCalls: [
                    {
                        name: 'confirmarAgendamento',
                        id: 'call-confirm',
                        args: {},
                    },
                ],
                candidates: [{ content: { parts: [] } }],
            })
            .mockImplementationOnce(
                async (request: {
                    contents: Array<{ parts?: Array<Record<string, unknown>> }>;
                }) => {
                    const functionResponse = request.contents
                        .flatMap((content) => content.parts ?? [])
                        .map(
                            (part) =>
                                part.functionResponse as
                                    | {
                                          response?: {
                                              result?: { instrucao?: string };
                                          };
                                      }
                                    | undefined,
                        )
                        .find(
                            (response) => response?.response?.result?.instrucao,
                        );
                    expect(
                        functionResponse?.response?.result?.instrucao,
                    ).toContain('chame prepararAgendamento agora');
                    return { text: 'Vou preparar um novo resumo.' };
                },
            );

        await processarMensagemWhatsapp(phone, 'sim', 'message-conflict');
        expect(mocks.sendWhatsAppText).toHaveBeenLastCalledWith(
            phone,
            'Esse horário acabou de ser reservado por outro cliente. Qual outro dia ou horário você prefere? Posso verificar a disponibilidade.',
        );
        expect(mocks.createBooking).toHaveBeenCalledTimes(1);

        await processarMensagemWhatsapp(phone, 'sim', 'message-after-conflict');
        expect(mocks.generateContent).toHaveBeenCalledTimes(2);
        expect(mocks.createBooking).toHaveBeenCalledTimes(1);
    });

    it('restaura rascunho após erro inesperado e tenta novamente no segundo sim', async () => {
        await seedDraft();
        await seedSummary();
        mocks.createBooking
            .mockRejectedValueOnce(new Error('database unavailable'))
            .mockResolvedValueOnce(booking);

        await processarMensagemWhatsapp(phone, 'sim', 'message-retry-1');
        expect(mocks.sendWhatsAppText).toHaveBeenLastCalledWith(
            phone,
            `Não consegui concluir o agendamento agora. Envie "sim" de novo para eu tentar mais uma vez.\n\n${summary}`,
        );
        expect(
            await pendingRepository.obterValido(phone, currentTime),
        ).not.toBeNull();

        await processarMensagemWhatsapp(phone, 'sim', 'message-retry-2');
        expect(mocks.createBooking).toHaveBeenCalledTimes(2);
        expect(mocks.sendWhatsAppText).toHaveBeenLastCalledWith(
            phone,
            'Agendamento confirmado: Corte, terça-feira, 20/10/2026, 13:00.',
        );
    });

    it.each([EstadoEscalonamento.ESCALADO, EstadoEscalonamento.HUMANO_ATIVO])(
        'não usa atalho em estado %s',
        async (estado) => {
            await seedDraft();
            await seedSummary();
            escalationRepository.obter = vi.fn().mockResolvedValue({
                estado,
                escaladoEm: currentTime,
            });

            await processarMensagemWhatsapp(phone, 'sim', 'message-state');

            expect(mocks.createBooking).not.toHaveBeenCalled();
            expect(mocks.generateContent).not.toHaveBeenCalled();
        },
    );

    it('messageId ausente segue para Gemini sem confirmar', async () => {
        await seedDraft();
        await seedSummary();

        await processarMensagemWhatsapp(phone, 'sim', null);

        expect(mocks.createBooking).not.toHaveBeenCalled();
        expect(mocks.generateContent).toHaveBeenCalledTimes(1);
    });

    it('usa messageId original da mensagem de áudio transcrita', async () => {
        await seedDraft();
        await seedSummary();
        const audioMessage: IncomingWhatsAppMessage = {
            ...makeIncomingMessage('audio-original-id', ''),
            kind: 'non_text',
            rawType: 'audio',
            text: null,
            media: {
                link: 'https://media.test/audio.ogg',
                id: 'audio-id',
                sha256: null,
                mimeType: 'audio/ogg',
            },
        };

        await processarMensagemRecebida(audioMessage);

        expect(mocks.transcribeAudio).toHaveBeenCalledTimes(1);
        expect(mocks.createBooking).toHaveBeenCalledTimes(1);
        expect(mocks.generateContent).not.toHaveBeenCalled();
    });

    it('serializa dois sims concorrentes pela fila do telefone', async () => {
        await seedDraft();
        await seedSummary();
        let releaseCreation!: () => void;
        let markCreationStarted!: () => void;
        const creationStarted = new Promise<void>((resolve) => {
            markCreationStarted = resolve;
        });
        const creationGate = new Promise<void>((resolve) => {
            releaseCreation = resolve;
        });
        mocks.createBooking.mockImplementationOnce(async () => {
            markCreationStarted();
            await creationGate;
            return booking;
        });

        const first = processarMensagemRecebida(
            makeIncomingMessage('message-queued-1', 'sim'),
        );
        await creationStarted;
        const second = processarMensagemRecebida(
            makeIncomingMessage('message-queued-2', 'sim'),
        );
        releaseCreation();
        await Promise.all([first, second]);

        expect(mocks.createBooking).toHaveBeenCalledTimes(1);
        expect(mocks.generateContent).not.toHaveBeenCalled();
        expect(mocks.sendWhatsAppText).toHaveBeenLastCalledWith(
            phone,
            'Esse agendamento já está confirmado: Corte, terça-feira, 20/10/2026, 13:00.',
        );
    });
});
