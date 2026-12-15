import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    generateContent: vi.fn(),
    listarTodosServicos: vi.fn(),
}));

vi.mock('@google/genai', () => ({
    GoogleGenAI: class MockGoogleGenAI {
        models = {
            generateContent: mocks.generateContent,
        };
    },
    FunctionCallingConfigMode: {
        AUTO: 'AUTO',
    },
}));

vi.mock('../repositories/configuracaoAgenda.repository', () => ({
    obter: async () => ({ horizonteDias: null, limiteAte: null }),
    definir: async (configuracao: unknown) => configuracao,
}));

vi.mock('../repositories/agendamento.repository', () => ({
    listarTodos: vi.fn().mockResolvedValue([]),
}));

vi.mock('../repositories/cliente.repository', () => ({
    buscarPorTelefone: vi.fn().mockResolvedValue(null),
    listarTodos: vi.fn().mockResolvedValue([]),
    criar: vi.fn().mockResolvedValue(null),
}));

vi.mock('../repositories/servico.repository', () => ({
    listarTodos: mocks.listarTodosServicos,
}));

vi.mock('../repositories/bloqueio.repository', () => ({
    listarTodos: vi.fn().mockResolvedValue([]),
}));

vi.mock('../repositories/pacote.repository', () => ({
    listarLiberadosParaGemini: vi.fn().mockResolvedValue([]),
}));

vi.mock('../repositories/horarioFuncionamento.repository', () => ({
    listarTodos: vi.fn().mockResolvedValue([]),
}));

vi.mock('./agendamento.service', () => ({
    TIME_ZONE: 'America/Sao_Paulo',
    atualizar: vi.fn(),
    cancelar: vi.fn(),
}));

const AGORA = new Date('2026-12-15T15:00:00Z');
const TELEFONE_CLIENTE = '5511999999999@s.whatsapp.net';

type GeminiModule = Awaited<typeof import('./gemini.service')>;

let gemini: GeminiModule;

function chamadaSemServico(data = '2026-12-15') {
    return {
        functionCalls: [
            {
                name: 'buscarHorariosDisponiveis',
                args: { data },
                id: 'call-horarios',
            },
        ],
    };
}

function mensagensEnviadas(): unknown[] {
    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
    return fetchMock.mock.calls;
}

describe('gemini.service: menu de serviços quando falta o serviço', () => {
    beforeEach(async () => {
        vi.resetModules();
        vi.clearAllMocks();
        vi.useFakeTimers();
        vi.setSystemTime(AGORA);

        process.env.GEMINI_API_KEY = 'gemini-test-key';
        process.env.EVOLUTION_API_KEY = 'evolution-test-key';
        process.env.WHATSAPP_PROVIDER = 'evolution';
        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', 'true');
        vi.stubEnv('WHATSAPP_INTERACTIVE_ALLOWLIST', '');
        vi.stubEnv('WHATSAPP_INTERACTIVE_SERVICE_MENU_ON_MISSING_ENABLED', 'true');

        global.fetch = vi.fn().mockResolvedValue({
            ok: true,
            text: vi.fn().mockResolvedValue(''),
            json: vi.fn().mockResolvedValue({}),
        }) as typeof fetch;

        mocks.generateContent.mockReset();
        mocks.listarTodosServicos.mockResolvedValue([]);

        gemini = await import('./gemini.service');
        const repository =
            await import('../repositories/escalation-state.repository');
        gemini.__testables.setEscalationStateRepository(
            new repository.InMemoryEscalationStateRepository(),
        );
    }, 30_000);

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllEnvs();
        delete process.env.GEMINI_API_KEY;
        delete process.env.EVOLUTION_API_KEY;
        delete process.env.WHATSAPP_PROVIDER;
    });

    it('devolve o sinal com a data, sem texto e sem segunda chamada ao Gemini', async () => {
        mocks.generateContent.mockResolvedValueOnce(chamadaSemServico());

        const resultado = await gemini.processarMensagemWhatsapp(
            TELEFONE_CLIENTE,
            'Tem vaga hj',
        );

        expect(resultado).toEqual({ menuServicos: { data: '2026-12-15' } });
        expect(mocks.generateContent).toHaveBeenCalledOnce();
        expect(mensagensEnviadas()).toHaveLength(0);
    }, 20_000);

    it('sinaliza data nula quando o Gemini não informa data', async () => {
        mocks.generateContent.mockResolvedValueOnce({
            functionCalls: [
                { name: 'buscarHorariosDisponiveis', args: {}, id: 'c1' },
            ],
        });

        const resultado = await gemini.processarMensagemWhatsapp(
            TELEFONE_CLIENTE,
            'Tem vaga?',
        );

        expect(resultado).toEqual({ menuServicos: { data: null } });
    }, 20_000);

    it('flag desligada: segue o fluxo antigo e o Gemini responde em texto', async () => {
        vi.stubEnv('WHATSAPP_INTERACTIVE_SERVICE_MENU_ON_MISSING_ENABLED', '');
        mocks.generateContent
            .mockResolvedValueOnce(chamadaSemServico())
            .mockResolvedValueOnce({
                functionCalls: [],
                text: 'Qual serviço você gostaria?',
            });

        const resultado = await gemini.processarMensagemWhatsapp(
            TELEFONE_CLIENTE,
            'Tem vaga hj',
        );

        expect(resultado).toBeUndefined();
        expect(mocks.generateContent).toHaveBeenCalledTimes(2);
        expect(mensagensEnviadas()).toHaveLength(1);
    }, 20_000);

    it('fluxo interativo desligado: segue o fluxo antigo', async () => {
        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', '');
        mocks.generateContent
            .mockResolvedValueOnce(chamadaSemServico())
            .mockResolvedValueOnce({
                functionCalls: [],
                text: 'Qual serviço você gostaria?',
            });

        const resultado = await gemini.processarMensagemWhatsapp(
            TELEFONE_CLIENTE,
            'Tem vaga hj',
        );

        expect(resultado).toBeUndefined();
        expect(mocks.generateContent).toHaveBeenCalledTimes(2);
    }, 20_000);

    it('com servicoId informado a tool roda normalmente', async () => {
        mocks.generateContent
            .mockResolvedValueOnce({
                functionCalls: [
                    {
                        name: 'buscarHorariosDisponiveis',
                        args: { data: '2026-12-15', servicoId: 'c123' },
                        id: 'c1',
                    },
                ],
            })
            .mockResolvedValueOnce({ functionCalls: [], text: 'Sem horários.' });

        const resultado = await gemini.processarMensagemWhatsapp(
            TELEFONE_CLIENTE,
            'Corte hoje',
        );

        // A tool chegou a executar (a consulta em si falha nos mocks mínimos);
        // o que importa aqui é que o sinal de menu não foi emitido.
        expect(resultado).toBeUndefined();
    }, 20_000);

    function respostaEmTexto(text: string) {
        mocks.generateContent.mockResolvedValueOnce({ functionCalls: [], text });
    }

    const PERGUNTA = 'Para verificar, qual serviço você deseja realizar?';

    it('troca a pergunta "qual serviço" pelo menu, com o dia citado', async () => {
        respostaEmTexto(PERGUNTA);

        const resultado = await gemini.processarMensagemWhatsapp(
            TELEFONE_CLIENTE,
            'tem vaga sexta?',
        );

        expect(resultado).toEqual({ menuServicos: { data: '2026-12-18' } });
        expect(mensagensEnviadas()).toHaveLength(0);
    }, 20_000);

    it('com serviço já escolhido no fluxo, mantém o texto', async () => {
        const store = await import('./interactive-flow-state.store');
        store
            .getInteractiveFlowStateStore()
            .set('5511999999999', { serviceId: 'c123', etapa: 'dia' });
        respostaEmTexto(PERGUNTA);

        const resultado = await gemini.processarMensagemWhatsapp(
            TELEFONE_CLIENTE,
            'tem vaga sexta?',
        );

        expect(resultado).toBeUndefined();
        expect(mensagensEnviadas()).toHaveLength(1);
    }, 20_000);

    it('resposta que não pergunta o serviço segue em texto', async () => {
        respostaEmTexto('Temos vaga sexta às 18h para o corte.');

        const resultado = await gemini.processarMensagemWhatsapp(
            TELEFONE_CLIENTE,
            'tem vaga sexta?',
        );

        expect(resultado).toBeUndefined();
        expect(mensagensEnviadas()).toHaveLength(1);
    }, 20_000);

    it.each([
        ['fora da allowlist', '5519997916667', undefined],
        ['allowlist sem entrada válida', 'abc', undefined],
        ['na allowlist', '5511999999999', { menuServicos: { data: null } }],
    ])(
        'allowlist própria: %s',
        async (_nome, allowlist, esperado) => {
            vi.stubEnv(
                'WHATSAPP_INTERACTIVE_SERVICE_MENU_ON_MISSING_ALLOWLIST',
                allowlist,
            );
            respostaEmTexto(PERGUNTA);

            const resultado = await gemini.processarMensagemWhatsapp(
                TELEFONE_CLIENTE,
                'tem vaga?',
            );

            expect(resultado).toEqual(esperado);
        },
        20_000,
    );

});
