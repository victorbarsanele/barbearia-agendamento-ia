import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    buscarClientePorTelefoneVariantes,
    classificarMidiaComprovante,
    obterEstadoEscalonamento,
    sendWhatsAppText,
} from './gemini.service';
import { reservarAvaliacaoDoDia } from '../repositories/agendamento.repository';
import { processarMensagemRecebida } from './whatsapp-incoming-message.service';
import { IncomingWhatsAppMessage } from '../whatsapp/types';
import {
    InMemoryEscalationStateRepository,
    setEscalationStateRepository,
} from '../repositories/escalation-state.repository';
import { downloadYCloudMedia } from '../whatsapp/ycloud-media-download';

vi.mock('./gemini.service', () => ({
    buscarClientePorTelefoneVariantes: vi.fn(),
    classificarMidiaComprovante: vi.fn(),
    escalarParaHumano: vi.fn(),
    obterEstadoEscalonamento: vi.fn(),
    processarMensagemWhatsapp: vi.fn(),
    sendWhatsAppText: vi.fn(),
    transcreverAudio: vi.fn(),
}));

vi.mock('../repositories/agendamento.repository', () => ({
    reservarAvaliacaoDoDia: vi.fn(),
}));

vi.mock('../whatsapp/ycloud-media-download', () => ({
    AUDIO_TRANSCRIPTION_MIME_TYPES: new Set(['audio/ogg']),
    compareAudioSha256: vi.fn().mockReturnValue(null),
    downloadYCloudMedia: vi.fn(),
    normalizeAudioMimeType: vi.fn((value: string | null) => value),
}));

const phone = '5511999999999';
const reviewUrl = 'https://g.page/r/exemplo/review';
const mensagemAvaliacao = `Obrigado pela preferência! Se puder, deixe uma avaliação rápida no Google, isso ajuda muito a barbearia: ${reviewUrl}`;
const avisoPadrao =
    'Olá! No momento só consigo entender mensagens escritas. Pode me enviar sua dúvida por texto?';

function criarImagem(
    overrides: Partial<IncomingWhatsAppMessage> = {},
): IncomingWhatsAppMessage {
    return {
        provider: 'ycloud',
        messageId: 'img-1',
        phone,
        alternateUserId: null,
        kind: 'non_text',
        rawType: 'image',
        rawSubtype: null,
        text: null,
        isGroup: false,
        isFromMe: false,
        media: {
            link: 'https://api.ycloud.com/v2/whatsapp/media/download/img?sig=x',
            id: 'img',
            sha256: null,
            mimeType: 'image/jpeg',
        },
        ...overrides,
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('AVALIACAO_GOOGLE_ENABLED', 'true');
    vi.stubEnv('GOOGLE_REVIEW_URL', reviewUrl);
    vi.mocked(obterEstadoEscalonamento).mockResolvedValue(null);
    vi.mocked(sendWhatsAppText).mockResolvedValue();
    vi.mocked(downloadYCloudMedia).mockResolvedValue({
        ok: true,
        data: Buffer.from('img'),
        contentType: 'image/jpeg',
    });
    vi.mocked(classificarMidiaComprovante).mockResolvedValue({
        ok: true,
        tipo: 'comprovante_pix',
        confianca: 0.95,
    });
    vi.mocked(buscarClientePorTelefoneVariantes).mockResolvedValue({
        id: 'cliente-1',
    } as never);
    vi.mocked(reservarAvaliacaoDoDia).mockResolvedValue({
        resultado: 'RESERVADO',
        ids: ['ag-1'],
    });
    setEscalationStateRepository(new InMemoryEscalationStateRepository());
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

describe('fluxo de comprovante com avaliação Google', () => {
    it('envia o texto fixo com o link configurado quando elegível', async () => {
        await processarMensagemRecebida(criarImagem());

        expect(reservarAvaliacaoDoDia).toHaveBeenCalledWith(
            'cliente-1',
            expect.any(Date),
        );
        expect(sendWhatsAppText).toHaveBeenCalledTimes(1);
        expect(sendWhatsAppText).toHaveBeenCalledWith(phone, mensagemAvaliacao);
    });

    it('mantém o aviso padrão com a flag desligada, sem baixar a mídia', async () => {
        vi.stubEnv('AVALIACAO_GOOGLE_ENABLED', 'false');

        await processarMensagemRecebida(criarImagem());

        expect(downloadYCloudMedia).not.toHaveBeenCalled();
        expect(sendWhatsAppText).toHaveBeenCalledWith(phone, avisoPadrao);
    });

    it('mantém o aviso padrão quando o link não está configurado ou não é https', async () => {
        vi.stubEnv('GOOGLE_REVIEW_URL', 'http://inseguro.example');

        await processarMensagemRecebida(criarImagem());

        expect(downloadYCloudMedia).not.toHaveBeenCalled();
        expect(sendWhatsAppText).toHaveBeenCalledWith(phone, avisoPadrao);
    });

    it('não usa o fluxo para outro provedor', async () => {
        await processarMensagemRecebida(criarImagem({ provider: 'evolution' }));

        expect(downloadYCloudMedia).not.toHaveBeenCalled();
        expect(sendWhatsAppText).toHaveBeenCalledWith(phone, avisoPadrao);
    });

    it('cai no aviso padrão sem link de mídia', async () => {
        await processarMensagemRecebida(criarImagem({ media: null }));

        expect(downloadYCloudMedia).not.toHaveBeenCalled();
        expect(sendWhatsAppText).toHaveBeenCalledWith(phone, avisoPadrao);
    });

    it.each([
        ['referencia_corte', 0.99],
        ['outro', 0.99],
        ['comprovante_pix', 0.84],
    ] as const)(
        'não pede avaliação para %s com confiança %s',
        async (tipo, confianca) => {
            vi.mocked(classificarMidiaComprovante).mockResolvedValue({
                ok: true,
                tipo,
                confianca,
            });

            await processarMensagemRecebida(criarImagem());

            expect(reservarAvaliacaoDoDia).not.toHaveBeenCalled();
            expect(sendWhatsAppText).toHaveBeenCalledWith(phone, avisoPadrao);
        },
    );

    it('pede avaliação no limiar exato de confiança', async () => {
        vi.mocked(classificarMidiaComprovante).mockResolvedValue({
            ok: true,
            tipo: 'comprovante_pix',
            confianca: 0.85,
        });

        await processarMensagemRecebida(criarImagem());

        expect(sendWhatsAppText).toHaveBeenCalledWith(phone, mensagemAvaliacao);
    });

    it('cai no aviso padrão quando a classificação falha', async () => {
        vi.mocked(classificarMidiaComprovante).mockResolvedValue({ ok: false });

        await processarMensagemRecebida(criarImagem());

        expect(sendWhatsAppText).toHaveBeenCalledWith(phone, avisoPadrao);
    });

    it('cai no aviso padrão para mime não suportado sem classificar', async () => {
        await processarMensagemRecebida(
            criarImagem({
                media: {
                    link: 'https://api.ycloud.com/v2/whatsapp/media/download/x',
                    id: 'x',
                    sha256: null,
                    mimeType: 'image/gif',
                },
            }),
        );

        expect(classificarMidiaComprovante).not.toHaveBeenCalled();
        expect(sendWhatsAppText).toHaveBeenCalledWith(phone, avisoPadrao);
    });

    it('cai no aviso padrão quando o download falha', async () => {
        vi.mocked(downloadYCloudMedia).mockResolvedValue({
            ok: false,
            reason: 'too_large',
        });

        await processarMensagemRecebida(criarImagem());

        expect(classificarMidiaComprovante).not.toHaveBeenCalled();
        expect(sendWhatsAppText).toHaveBeenCalledWith(phone, avisoPadrao);
    });

    it('cai no aviso padrão quando o cliente não existe', async () => {
        vi.mocked(buscarClientePorTelefoneVariantes).mockResolvedValue(null);

        await processarMensagemRecebida(criarImagem());

        expect(reservarAvaliacaoDoDia).not.toHaveBeenCalled();
        expect(sendWhatsAppText).toHaveBeenCalledWith(phone, avisoPadrao);
    });

    it('responde com texto neutro, sem link, quando não há agendamento elegível', async () => {
        vi.mocked(reservarAvaliacaoDoDia).mockResolvedValue({
            resultado: 'SEM_ELEGIVEL',
        });

        await processarMensagemRecebida(criarImagem());

        expect(sendWhatsAppText).toHaveBeenCalledTimes(1);
        expect(sendWhatsAppText).toHaveBeenCalledWith(
            phone,
            'Recebi seu comprovante, obrigado!',
        );
    });

    it.each(['JA_SOLICITADO', 'CONCORRENCIA'] as const)(
        'fica em silêncio quando a reserva retorna %s',
        async (resultado) => {
            vi.mocked(reservarAvaliacaoDoDia).mockResolvedValue({ resultado });

            await processarMensagemRecebida(criarImagem());

            expect(sendWhatsAppText).not.toHaveBeenCalled();
        },
    );

    it('não reenvia o link nem o aviso quando o envio falha (sem reverter reserva)', async () => {
        vi.mocked(sendWhatsAppText).mockRejectedValue(new Error('falha'));

        await processarMensagemRecebida(criarImagem());

        expect(sendWhatsAppText).toHaveBeenCalledTimes(1);
        expect(reservarAvaliacaoDoDia).toHaveBeenCalledTimes(1);
    });

    it('o PDF seguinte do mesmo comprovante não gera nova mensagem de link', async () => {
        vi.mocked(reservarAvaliacaoDoDia)
            .mockResolvedValueOnce({ resultado: 'RESERVADO', ids: ['ag-1'] })
            .mockResolvedValueOnce({ resultado: 'JA_SOLICITADO' });

        await processarMensagemRecebida(criarImagem());
        await processarMensagemRecebida(
            criarImagem({ messageId: 'img-2', rawType: 'document' }),
        );

        expect(classificarMidiaComprovante).toHaveBeenCalledTimes(2);
        expect(sendWhatsAppText).toHaveBeenCalledTimes(1);
        expect(sendWhatsAppText).toHaveBeenCalledWith(phone, mensagemAvaliacao);
    });

    it('suprime o fluxo quando o estado não é BOT', async () => {
        vi.mocked(obterEstadoEscalonamento).mockResolvedValue({
            estado: 'HUMANO_ATIVO',
        } as never);

        await processarMensagemRecebida(criarImagem());

        expect(downloadYCloudMedia).not.toHaveBeenCalled();
        expect(sendWhatsAppText).not.toHaveBeenCalled();
    });

    it('funciona para documento PDF', async () => {
        vi.mocked(downloadYCloudMedia).mockResolvedValue({
            ok: true,
            data: Buffer.from('pdf'),
            contentType: 'application/pdf',
        });

        await processarMensagemRecebida(
            criarImagem({
                rawType: 'document',
                media: {
                    link: 'https://api.ycloud.com/v2/whatsapp/media/download/doc',
                    id: 'doc',
                    sha256: null,
                    mimeType: 'application/pdf',
                    filename: 'comprovante.pdf',
                },
            }),
        );

        expect(classificarMidiaComprovante).toHaveBeenCalledWith(
            expect.any(Buffer),
            'application/pdf',
            expect.objectContaining({ origem: 'comprovante' }),
        );
        expect(sendWhatsAppText).toHaveBeenCalledWith(phone, mensagemAvaliacao);
    });
});

describe('comprovante: cooldown, orçamento, recheck e limites próprios', () => {
    const referencia = {
        ok: true,
        tipo: 'referencia_corte',
        confianca: 0.99,
    } as const;
    const neutra = 'Recebi seu comprovante, obrigado!';

    afterEach(() => {
        vi.useRealTimers();
    });

    it('referência de corte seguida de comprovante: o segundo é classificado e recebe o link', async () => {
        vi.mocked(classificarMidiaComprovante).mockResolvedValueOnce(
            referencia,
        );

        await processarMensagemRecebida(criarImagem());
        await processarMensagemRecebida(criarImagem({ messageId: 'img-2' }));

        expect(classificarMidiaComprovante).toHaveBeenCalledTimes(2);
        expect(sendWhatsAppText).toHaveBeenNthCalledWith(1, phone, avisoPadrao);
        expect(sendWhatsAppText).toHaveBeenNthCalledWith(
            2,
            phone,
            mensagemAvaliacao,
        );
    });

    it('duas mídias que geram aviso padrão respeitam o cooldown do aviso', async () => {
        vi.mocked(classificarMidiaComprovante).mockResolvedValue(referencia);

        await processarMensagemRecebida(criarImagem());
        await processarMensagemRecebida(criarImagem({ messageId: 'img-2' }));

        expect(sendWhatsAppText).toHaveBeenCalledTimes(1);
        expect(sendWhatsAppText).toHaveBeenCalledWith(phone, avisoPadrao);
    });

    it('enviar o link não consome o cooldown do aviso', async () => {
        await processarMensagemRecebida(criarImagem());
        vi.mocked(classificarMidiaComprovante).mockResolvedValue(referencia);
        await processarMensagemRecebida(criarImagem({ messageId: 'img-2' }));

        expect(sendWhatsAppText).toHaveBeenNthCalledWith(
            1,
            phone,
            mensagemAvaliacao,
        );
        expect(sendWhatsAppText).toHaveBeenNthCalledWith(2, phone, avisoPadrao);
    });

    it('a resposta neutra não consome o cooldown do aviso', async () => {
        vi.mocked(reservarAvaliacaoDoDia).mockResolvedValueOnce({
            resultado: 'SEM_ELEGIVEL',
        });

        await processarMensagemRecebida(criarImagem());
        vi.mocked(classificarMidiaComprovante).mockResolvedValue(referencia);
        await processarMensagemRecebida(criarImagem({ messageId: 'img-2' }));

        expect(sendWhatsAppText).toHaveBeenNthCalledWith(1, phone, neutra);
        expect(sendWhatsAppText).toHaveBeenNthCalledWith(2, phone, avisoPadrao);
    });

    it('falha de envio da resposta neutra é só registrada, sem exceção nem retentativa', async () => {
        vi.mocked(reservarAvaliacaoDoDia).mockResolvedValue({
            resultado: 'SEM_ELEGIVEL',
        });
        vi.mocked(sendWhatsAppText).mockRejectedValue(new Error('falha'));

        await expect(
            processarMensagemRecebida(criarImagem()),
        ).resolves.toBeUndefined();

        expect(sendWhatsAppText).toHaveBeenCalledTimes(1);
        expect(sendWhatsAppText).toHaveBeenCalledWith(phone, neutra);
    });

    it.each([
        [
            'download falha',
            () =>
                vi.mocked(downloadYCloudMedia).mockResolvedValueOnce({
                    ok: false,
                    reason: 'timeout',
                }),
        ],
        [
            'mime rejeitado após o download',
            () =>
                vi.mocked(downloadYCloudMedia).mockResolvedValueOnce({
                    ok: true,
                    data: Buffer.from('x'),
                    contentType: 'image/gif',
                }),
        ],
        [
            'classificação retorna ok:false',
            () =>
                vi
                    .mocked(classificarMidiaComprovante)
                    .mockResolvedValueOnce({ ok: false }),
        ],
    ])(
        '%s: a mídia seguinte ainda é classificada e recebe o link',
        async (_nome, preparar) => {
            preparar();
            const semMime = criarImagem({
                media: {
                    link: 'https://api.ycloud.com/v2/whatsapp/media/download/a',
                    id: 'a',
                    sha256: null,
                    mimeType: null,
                },
            });

            await processarMensagemRecebida(semMime);
            await processarMensagemRecebida({ ...semMime, messageId: 'img-2' });

            expect(sendWhatsAppText).toHaveBeenLastCalledWith(
                phone,
                mensagemAvaliacao,
            );
        },
    );

    describe('orçamento de classificações', () => {
        it('abaixo do limite classifica; acima não baixa nem chama o Gemini e cai no aviso padrão', async () => {
            vi.stubEnv('COMPROVANTE_MAX_CLASSIFICACOES', '1');

            await processarMensagemRecebida(criarImagem());
            await processarMensagemRecebida(
                criarImagem({ messageId: 'img-2' }),
            );

            expect(downloadYCloudMedia).toHaveBeenCalledTimes(1);
            expect(classificarMidiaComprovante).toHaveBeenCalledTimes(1);
            expect(sendWhatsAppText).toHaveBeenNthCalledWith(
                1,
                phone,
                mensagemAvaliacao,
            );
            expect(sendWhatsAppText).toHaveBeenNthCalledWith(
                2,
                phone,
                avisoPadrao,
            );
        });

        it('zera ao fim da janela', async () => {
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(new Date('2030-03-15T12:00:00.000Z'));
            vi.stubEnv('COMPROVANTE_MAX_CLASSIFICACOES', '1');
            vi.stubEnv('COMPROVANTE_JANELA_MS', '60000');

            await processarMensagemRecebida(criarImagem());
            vi.setSystemTime(new Date('2030-03-15T12:01:01.000Z'));
            await processarMensagemRecebida(
                criarImagem({ messageId: 'img-2' }),
            );

            expect(classificarMidiaComprovante).toHaveBeenCalledTimes(2);
        });

        it('mime do payload rejeitado não consome orçamento', async () => {
            vi.stubEnv('COMPROVANTE_MAX_CLASSIFICACOES', '1');

            await processarMensagemRecebida(
                criarImagem({
                    media: {
                        link: 'https://api.ycloud.com/v2/whatsapp/media/download/g',
                        id: 'g',
                        sha256: null,
                        mimeType: 'image/gif',
                    },
                }),
            );
            await processarMensagemRecebida(
                criarImagem({ messageId: 'img-2' }),
            );

            expect(downloadYCloudMedia).toHaveBeenCalledTimes(1);
            expect(sendWhatsAppText).toHaveBeenLastCalledWith(
                phone,
                mensagemAvaliacao,
            );
        });

        it('estado humano não consome orçamento nem baixa a mídia', async () => {
            vi.mocked(obterEstadoEscalonamento).mockResolvedValue({
                estado: 'ESCALADO',
            } as never);

            await processarMensagemRecebida(criarImagem());

            expect(downloadYCloudMedia).not.toHaveBeenCalled();
        });
    });

    describe('recheck do estado humano', () => {
        it('não envia o link se o estado vira humano após a classificação', async () => {
            vi.mocked(classificarMidiaComprovante).mockImplementation(
                async () => {
                    vi.mocked(obterEstadoEscalonamento).mockResolvedValue({
                        estado: 'HUMANO_ATIVO',
                    } as never);
                    return {
                        ok: true,
                        tipo: 'comprovante_pix',
                        confianca: 0.95,
                    };
                },
            );

            await processarMensagemRecebida(criarImagem());

            expect(reservarAvaliacaoDoDia).not.toHaveBeenCalled();
            expect(sendWhatsAppText).not.toHaveBeenCalled();
        });

        it('não envia a resposta neutra se o estado vira humano durante a reserva', async () => {
            vi.mocked(reservarAvaliacaoDoDia).mockImplementation(async () => {
                vi.mocked(obterEstadoEscalonamento).mockResolvedValue({
                    estado: 'HUMANO_ATIVO',
                } as never);
                return { resultado: 'SEM_ELEGIVEL' };
            });

            await processarMensagemRecebida(criarImagem());

            expect(sendWhatsAppText).not.toHaveBeenCalled();
        });
    });

    describe('limites próprios do comprovante', () => {
        it('AUDIO_* não afeta o download; usa os padrões de COMPROVANTE_*', async () => {
            vi.stubEnv('AUDIO_MAX_BYTES', '1');
            vi.stubEnv('AUDIO_DOWNLOAD_TIMEOUT_MS', '1');

            await processarMensagemRecebida(criarImagem());

            expect(downloadYCloudMedia).toHaveBeenCalledWith(
                expect.any(String),
                3_000_000,
                15_000,
            );
        });

        it('COMPROVANTE_* configura o download', async () => {
            vi.stubEnv('COMPROVANTE_MAX_BYTES', '5000000');
            vi.stubEnv('COMPROVANTE_DOWNLOAD_TIMEOUT_MS', '20000');

            await processarMensagemRecebida(criarImagem());

            expect(downloadYCloudMedia).toHaveBeenCalledWith(
                expect.any(String),
                5_000_000,
                20_000,
            );
        });
    });
});
