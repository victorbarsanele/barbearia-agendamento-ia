import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    getWhatsAppProvider,
    getWhatsAppInteractiveMenuText,
    isWhatsAppInteractiveEnabled,
    isInteractiveDeterministicSummaryEnabled,
    isInteractiveMyAppointmentsAtivoPara,
    isInteractiveRescheduleAtivoPara,
    validateWhatsAppConfiguration,
} from './config';
import { getWhatsAppAllowlist } from './allowlist';

afterEach(() => {
    vi.unstubAllEnvs();
});

describe('WhatsApp configuration', () => {
    it('keeps interactive messaging disabled unless explicitly enabled', () => {
        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', '');
        expect(isWhatsAppInteractiveEnabled()).toBe(false);

        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', 'true');
        expect(isWhatsAppInteractiveEnabled()).toBe(true);

        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', '1');
        expect(isWhatsAppInteractiveEnabled()).toBe(false);
    });

    it('keeps deterministic interactive summaries disabled unless exactly true', () => {
        vi.stubEnv('INTERACTIVE_DETERMINISTIC_SUMMARY_ENABLED', '');
        expect(isInteractiveDeterministicSummaryEnabled()).toBe(false);

        vi.stubEnv('INTERACTIVE_DETERMINISTIC_SUMMARY_ENABLED', 'true');
        expect(isInteractiveDeterministicSummaryEnabled()).toBe(true);

        vi.stubEnv('INTERACTIVE_DETERMINISTIC_SUMMARY_ENABLED', '1');
        expect(isInteractiveDeterministicSummaryEnabled()).toBe(false);
    });

    it.each([
        ['', '', false],
        ['1', '', false],
        ['true', '', true],
        ['true', '5511999999999', true],
        ['true', '5511888888888', false],
        ['true', 'invalida', false],
    ])(
        'gates my appointments by its own flag %j and allowlist %j',
        (enabled, allowlist, expected) => {
            vi.stubEnv(
                'WHATSAPP_INTERACTIVE_MY_APPOINTMENTS_ENABLED',
                enabled,
            );
            vi.stubEnv(
                'WHATSAPP_INTERACTIVE_MY_APPOINTMENTS_ALLOWLIST',
                allowlist,
            );
            expect(isInteractiveMyAppointmentsAtivoPara('5511999999999')).toBe(
                expected,
            );
        },
    );

    it.each([
        ['true', 'true', '', true],
        ['true', '', '', false],
        ['', 'true', '', false],
        ['true', 'true', '5511999999999', true],
        ['true', 'true', '5511888888888', false],
        ['true', 'true', 'invalida', false],
    ])(
        'gates rescheduling: my appointments %j, own flag %j, allowlist %j',
        (myAppointments, enabled, allowlist, expected) => {
            vi.stubEnv(
                'WHATSAPP_INTERACTIVE_MY_APPOINTMENTS_ENABLED',
                myAppointments,
            );
            vi.stubEnv('WHATSAPP_INTERACTIVE_MY_APPOINTMENTS_ALLOWLIST', '');
            vi.stubEnv('WHATSAPP_INTERACTIVE_RESCHEDULE_ENABLED', enabled);
            vi.stubEnv('WHATSAPP_INTERACTIVE_RESCHEDULE_ALLOWLIST', allowlist);
            expect(isInteractiveRescheduleAtivoPara('5511999999999')).toBe(
                expected,
            );
        },
    );

    it('uses the default interactive menu text unless configured', () => {
        vi.stubEnv('WHATSAPP_INTERACTIVE_MENU_TEXT', '');
        expect(getWhatsAppInteractiveMenuText()).toBe(
            'Olá! Como posso ajudar?',
        );

        vi.stubEnv('WHATSAPP_INTERACTIVE_MENU_TEXT', '  Escolha uma opção  ');
        expect(getWhatsAppInteractiveMenuText()).toBe('Escolha uma opção');
    });

    it('defaults to Evolution and requires no YCloud configuration', () => {
        vi.stubEnv('WHATSAPP_PROVIDER', '');
        vi.stubEnv('YCLOUD_API_KEY', '');
        vi.stubEnv('YCLOUD_WEBHOOK_SECRET', '');
        vi.stubEnv('YCLOUD_FROM_NUMBER', '');
        vi.stubEnv('BARBER_PHONE', '');

        expect(getWhatsAppProvider()).toBe('evolution');
        expect(validateWhatsAppConfiguration()).toBeUndefined();
    });

    it('rejects invalid provider with permitted options in the error', () => {
        vi.stubEnv('WHATSAPP_PROVIDER', 'other');
        expect(() => validateWhatsAppConfiguration()).toThrow(
            'WHATSAPP_PROVIDER inválido; valores permitidos: evolution, ycloud.',
        );
    });

    it('requires all YCloud values without exposing their contents', () => {
        vi.stubEnv('WHATSAPP_PROVIDER', 'ycloud');
        vi.stubEnv('YCLOUD_API_KEY', '');
        vi.stubEnv('YCLOUD_WEBHOOK_SECRET', '');
        vi.stubEnv('YCLOUD_FROM_NUMBER', '');
        vi.stubEnv('BARBER_PHONE', '');

        expect(() => validateWhatsAppConfiguration()).toThrow(
            'Configuração YCloud incompleta; variáveis obrigatórias: YCLOUD_API_KEY, YCLOUD_WEBHOOK_SECRET, YCLOUD_FROM_NUMBER, BARBER_PHONE.',
        );
    });

    it('rejects barber number matching the connected number after normalization', () => {
        vi.stubEnv('WHATSAPP_PROVIDER', 'ycloud');
        vi.stubEnv('YCLOUD_API_KEY', 'test-key');
        vi.stubEnv('YCLOUD_WEBHOOK_SECRET', 'test-secret');
        vi.stubEnv('YCLOUD_FROM_NUMBER', '+5511999999999');
        vi.stubEnv('BARBER_PHONE', '11999999999');

        expect(() => validateWhatsAppConfiguration()).toThrow(
            'BARBER_PHONE não pode ser igual a YCLOUD_FROM_NUMBER.',
        );
    });

    it('accepts complete YCloud configuration with distinct numbers', () => {
        vi.stubEnv('WHATSAPP_PROVIDER', 'ycloud');
        vi.stubEnv('YCLOUD_API_KEY', 'test-key');
        vi.stubEnv('YCLOUD_WEBHOOK_SECRET', 'test-secret');
        vi.stubEnv('YCLOUD_FROM_NUMBER', '+5511888888888');
        vi.stubEnv('BARBER_PHONE', '5511999999999');

        expect(validateWhatsAppConfiguration()).toBeUndefined();
    });

    it.each([undefined, '', '   '])(
        'disables allowlist when unset or blank: %s',
        (value) => {
            if (value === undefined) {
                delete process.env.WHATSAPP_ALLOWLIST;
            } else {
                vi.stubEnv('WHATSAPP_ALLOWLIST', value);
            }

            expect(getWhatsAppAllowlist()).toEqual({
                active: false,
                phones: new Set(),
            });
        },
    );

    it('fails startup when allowlist has content but no valid phone', () => {
        vi.stubEnv('WHATSAPP_ALLOWLIST', 'abc, +++, 123');

        expect(() => validateWhatsAppConfiguration()).toThrow(
            'WHATSAPP_ALLOWLIST contém conteúdo, mas nenhuma entrada válida.',
        );
    });

    it('canonicalizes and deduplicates allowlist numbers, logging count only', () => {
        vi.stubEnv(
            'WHATSAPP_ALLOWLIST',
            '+55 (11) 99999-9999, 551198765432, +55 (11) 99999-9999',
        );
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});

        validateWhatsAppConfiguration();

        expect(getWhatsAppAllowlist()).toMatchObject({
            active: true,
            phones: new Set(['5511999999999', '5511998765432']),
        });
        expect(info).toHaveBeenCalledWith(
            '[WHATSAPP] Lista de teste ativa; números: 2.',
        );
        expect(JSON.stringify(info.mock.calls)).not.toContain('5511999999999');
        info.mockRestore();
    });
});
