export const MENSAGEM_AVALIACAO_GOOGLE_PREFIXO =
    'Obrigado pela preferência! Se puder, deixe uma avaliação rápida no Google, isso ajuda muito a barbearia:';
export const MENSAGEM_COMPROVANTE_NEUTRA = 'Recebi seu comprovante, obrigado!';

export function montarMensagemAvaliacaoGoogle(link: string): string {
    return `${MENSAGEM_AVALIACAO_GOOGLE_PREFIXO} ${link}`;
}

export interface ComprovanteConfig {
    maxClassificacoes: number;
    janelaMs: number;
    maxBytes: number;
    downloadTimeoutMs: number;
}

export const DEFAULT_COMPROVANTE_CONFIG: ComprovanteConfig = {
    maxClassificacoes: 3,
    janelaMs: 600_000,
    maxBytes: 3_000_000,
    downloadTimeoutMs: 15_000,
};

function readPositiveInteger(
    value: string | undefined,
    fallback: number,
): number {
    if (value === undefined || value.trim() === '') {
        return fallback;
    }

    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function getComprovanteConfig(
    env: NodeJS.ProcessEnv = process.env,
): ComprovanteConfig {
    return {
        maxClassificacoes: readPositiveInteger(
            env.COMPROVANTE_MAX_CLASSIFICACOES,
            DEFAULT_COMPROVANTE_CONFIG.maxClassificacoes,
        ),
        janelaMs: readPositiveInteger(
            env.COMPROVANTE_JANELA_MS,
            DEFAULT_COMPROVANTE_CONFIG.janelaMs,
        ),
        maxBytes: readPositiveInteger(
            env.COMPROVANTE_MAX_BYTES,
            DEFAULT_COMPROVANTE_CONFIG.maxBytes,
        ),
        downloadTimeoutMs: readPositiveInteger(
            env.COMPROVANTE_DOWNLOAD_TIMEOUT_MS,
            DEFAULT_COMPROVANTE_CONFIG.downloadTimeoutMs,
        ),
    };
}

export interface AvaliacaoGoogleConfig {
    enabled: boolean;
    reviewUrl: string | null;
}

function readHttpsUrl(value: string | undefined): string | null {
    const trimmed = value?.trim();
    if (!trimmed) {
        return null;
    }

    try {
        const url = new URL(trimmed);
        return url.protocol === 'https:' ? trimmed : null;
    } catch {
        return null;
    }
}

export function getAvaliacaoGoogleConfig(
    env: NodeJS.ProcessEnv = process.env,
): AvaliacaoGoogleConfig {
    return {
        enabled: env.AVALIACAO_GOOGLE_ENABLED === 'true',
        reviewUrl: readHttpsUrl(env.GOOGLE_REVIEW_URL),
    };
}
