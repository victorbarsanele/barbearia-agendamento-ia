export const DEFAULT_WHATSAPP_RATE_LIMIT_CONFIG = {
    windowMs: 60_000,
    maxMessages: 8,
    softblockMs: 300_000,
    dailyMaxMessages: 80,
    noticeText:
        'Recebi muitas mensagens em pouco tempo. Aguarde alguns minutos e envie novamente.',
};

export interface WhatsAppRateLimitConfig {
    windowMs: number;
    maxMessages: number;
    softblockMs: number;
    dailyMaxMessages: number;
    noticeText: string;
}

function readPositiveInteger(
    value: string | undefined,
    fallback: number,
): number {
    if (value === undefined || value.trim() === '') return fallback;

    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function parseWhatsAppRateLimitConfig(
    env: NodeJS.ProcessEnv = process.env,
): WhatsAppRateLimitConfig {
    const noticeText = env.WHATSAPP_RATE_LIMIT_NOTICE_TEXT?.trim();

    return {
        windowMs: readPositiveInteger(
            env.WHATSAPP_RATE_LIMIT_WINDOW_MS,
            DEFAULT_WHATSAPP_RATE_LIMIT_CONFIG.windowMs,
        ),
        maxMessages: readPositiveInteger(
            env.WHATSAPP_RATE_LIMIT_MAX_MESSAGES,
            DEFAULT_WHATSAPP_RATE_LIMIT_CONFIG.maxMessages,
        ),
        softblockMs: readPositiveInteger(
            env.WHATSAPP_RATE_LIMIT_SOFTBLOCK_MS,
            DEFAULT_WHATSAPP_RATE_LIMIT_CONFIG.softblockMs,
        ),
        dailyMaxMessages: readPositiveInteger(
            env.WHATSAPP_DAILY_MAX_MESSAGES,
            DEFAULT_WHATSAPP_RATE_LIMIT_CONFIG.dailyMaxMessages,
        ),
        noticeText: noticeText || DEFAULT_WHATSAPP_RATE_LIMIT_CONFIG.noticeText,
    };
}
