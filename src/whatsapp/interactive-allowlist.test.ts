import { afterEach, describe, expect, it, vi } from 'vitest';
import { interactiveAtivoPara } from './config';

afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

describe('interactiveAtivoPara', () => {
    it('blocks interactive behavior when the feature flag is off', () => {
        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', 'false');
        vi.stubEnv('WHATSAPP_INTERACTIVE_ALLOWLIST', '5511999999999');

        expect(interactiveAtivoPara('5511999999999')).toEqual({
            ativo: false,
            motivo: 'desativado',
        });
    });

    it.each([undefined, '', '   '])(
        'allows all numbers when the interactive allowlist is empty: %s',
        (allowlist) => {
            vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', 'true');
            if (allowlist === undefined) {
                delete process.env.WHATSAPP_INTERACTIVE_ALLOWLIST;
            } else {
                vi.stubEnv('WHATSAPP_INTERACTIVE_ALLOWLIST', allowlist);
            }

            expect(interactiveAtivoPara('5511999999999')).toEqual({
                ativo: true,
                motivo: 'todos',
            });
        },
    );

    it('allows a listed number and denies a number outside the list', () => {
        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', 'true');
        vi.stubEnv('WHATSAPP_INTERACTIVE_ALLOWLIST', '+55 (11) 99999-9999');

        expect(interactiveAtivoPara('5511999999999')).toEqual({
            ativo: true,
            motivo: 'allowlist',
        });
        expect(interactiveAtivoPara('5511888888888')).toEqual({
            ativo: false,
            motivo: 'fora_da_allowlist',
        });
    });

    it('uses the same phone normalization as the global allowlist', () => {
        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', 'true');
        vi.stubEnv('WHATSAPP_INTERACTIVE_ALLOWLIST', '11999999999');

        expect(interactiveAtivoPara('+55 (11) 99999-9999')).toEqual({
            ativo: true,
            motivo: 'allowlist',
        });
    });

    it('logs only the decision and the last four phone digits', () => {
        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', 'true');
        vi.stubEnv('WHATSAPP_INTERACTIVE_ALLOWLIST', '5511888888888');
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});

        interactiveAtivoPara('5511999999999');

        expect(info).toHaveBeenCalledWith(
            '[WHATSAPP] interactive_access_decision',
            {
                telefoneFinal: '9999',
                ativo: false,
                motivo: 'fora_da_allowlist',
            },
        );
        expect(JSON.stringify(info.mock.calls)).not.toContain('5511999999999');
    });
});
