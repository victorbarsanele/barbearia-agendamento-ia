import { describe, expect, it } from 'vitest';
import {
    DEFAULT_WHATSAPP_RATE_LIMIT_CONFIG,
    parseWhatsAppRateLimitConfig,
} from './whatsapp-rate-limit-config';

describe('parseWhatsAppRateLimitConfig', () => {
    it('uses the documented defaults', () => {
        expect(parseWhatsAppRateLimitConfig({})).toEqual(
            DEFAULT_WHATSAPP_RATE_LIMIT_CONFIG,
        );
    });

    it('parses valid positive integer values and trims the notice', () => {
        expect(
            parseWhatsAppRateLimitConfig({
                WHATSAPP_RATE_LIMIT_WINDOW_MS: '120000',
                WHATSAPP_RATE_LIMIT_MAX_MESSAGES: '12',
                WHATSAPP_RATE_LIMIT_SOFTBLOCK_MS: '30000',
                WHATSAPP_DAILY_MAX_MESSAGES: '100',
                WHATSAPP_RATE_LIMIT_NOTICE_TEXT: '  Aguarde.  ',
            }),
        ).toEqual({
            windowMs: 120_000,
            maxMessages: 12,
            softblockMs: 30_000,
            dailyMaxMessages: 100,
            noticeText: 'Aguarde.',
        });
    });

    it('falls back for invalid, fractional, zero, and unsafe numeric values', () => {
        expect(
            parseWhatsAppRateLimitConfig({
                WHATSAPP_RATE_LIMIT_WINDOW_MS: '1.5',
                WHATSAPP_RATE_LIMIT_MAX_MESSAGES: '0',
                WHATSAPP_RATE_LIMIT_SOFTBLOCK_MS: 'NaN',
                WHATSAPP_DAILY_MAX_MESSAGES: '9007199254740992',
                WHATSAPP_RATE_LIMIT_NOTICE_TEXT: '  ',
            }),
        ).toEqual(DEFAULT_WHATSAPP_RATE_LIMIT_CONFIG);
    });
});
