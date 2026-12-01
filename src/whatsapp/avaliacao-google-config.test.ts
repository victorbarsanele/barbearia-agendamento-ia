import { describe, expect, it } from 'vitest';
import {
    getAvaliacaoGoogleConfig,
    getComprovanteConfig,
    montarMensagemAvaliacaoGoogle,
} from './avaliacao-google-config';

describe('getAvaliacaoGoogleConfig', () => {
    it('vem desligada e sem link por padrão', () => {
        expect(getAvaliacaoGoogleConfig({})).toEqual({
            enabled: false,
            reviewUrl: null,
        });
    });

    it('só liga com o valor exato "true"', () => {
        for (const value of ['TRUE', '1', 'yes', '']) {
            expect(
                getAvaliacaoGoogleConfig({ AVALIACAO_GOOGLE_ENABLED: value })
                    .enabled,
            ).toBe(false);
        }
        expect(
            getAvaliacaoGoogleConfig({ AVALIACAO_GOOGLE_ENABLED: 'true' })
                .enabled,
        ).toBe(true);
    });

    it('aceita apenas URL https válida', () => {
        expect(
            getAvaliacaoGoogleConfig({
                GOOGLE_REVIEW_URL: ' https://g.page/r/x/review ',
            }).reviewUrl,
        ).toBe('https://g.page/r/x/review');
        for (const value of ['http://g.page/x', 'g.page/x', 'texto', '   ']) {
            expect(
                getAvaliacaoGoogleConfig({ GOOGLE_REVIEW_URL: value })
                    .reviewUrl,
            ).toBeNull();
        }
    });
});

describe('montarMensagemAvaliacaoGoogle', () => {
    it('inclui o link fornecido ao final do texto fixo', () => {
        expect(
            montarMensagemAvaliacaoGoogle('https://g.page/r/x/review'),
        ).toMatch(/ https:\/\/g\.page\/r\/x\/review$/);
    });
});

describe('getComprovanteConfig', () => {
    const padrao = {
        maxClassificacoes: 3,
        janelaMs: 600_000,
        maxBytes: 3_000_000,
        downloadTimeoutMs: 15_000,
    };

    it('usa os padrões quando ausente', () => {
        expect(getComprovanteConfig({})).toEqual(padrao);
    });

    it('lê valores válidos', () => {
        expect(
            getComprovanteConfig({
                COMPROVANTE_MAX_CLASSIFICACOES: '5',
                COMPROVANTE_JANELA_MS: '1000',
                COMPROVANTE_MAX_BYTES: '2000',
                COMPROVANTE_DOWNLOAD_TIMEOUT_MS: '300',
            }),
        ).toEqual({
            maxClassificacoes: 5,
            janelaMs: 1000,
            maxBytes: 2000,
            downloadTimeoutMs: 300,
        });
    });

    it.each(['abc', '0', '-1', '', '1.5'])(
        'cai no padrão para valor inválido %j',
        (valor) => {
            expect(
                getComprovanteConfig({
                    COMPROVANTE_MAX_CLASSIFICACOES: valor,
                    COMPROVANTE_JANELA_MS: valor,
                    COMPROVANTE_MAX_BYTES: valor,
                    COMPROVANTE_DOWNLOAD_TIMEOUT_MS: valor,
                }),
            ).toEqual(padrao);
        },
    );

    it('ignora AUDIO_MAX_BYTES', () => {
        expect(getComprovanteConfig({ AUDIO_MAX_BYTES: '1' })).toEqual(padrao);
    });
});
